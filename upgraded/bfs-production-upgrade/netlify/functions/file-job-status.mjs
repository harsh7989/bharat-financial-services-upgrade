import { db } from './shared/admin.mjs';
import { requireUser, getLeadForUser, errorStatus } from './shared/auth.mjs';
import { json, methodNotAllowed } from './shared/http.mjs';

function timestampMillis(value) {
  if (!value) return NaN;
  if (typeof value.toMillis === 'function') return value.toMillis();
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;

  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : NaN;
}
export default async (request) => {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  try {
    const user=await requireUser(request,['admin','staff']);
    const url=new URL(request.url); const jobId=url.searchParams.get('jobId'); const leadId=url.searchParams.get('leadId');
    await getLeadForUser(user,leadId,'files.read');
    const snap=await db.collection('fileJobs').doc(String(jobId||'')).get();
    if (!snap.exists || snap.data().leadId!==leadId || snap.data().createdByUid!==user.uid) return json(404,{error:'PDF job not found.'});
    const d=snap.data();
    const updatedMs = timestampMillis(d.updatedAt);
    const jobTimeMs = Number.isFinite(updatedMs) ? updatedMs : timestampMillis(d.createdAt);
    const timedOut = d.status === 'processing' &&
      Number.isFinite(jobTimeMs) &&
      Date.now() - jobTimeMs > 16 * 60 * 1000;

    return json(200,{
      status: timedOut ? 'failed' : d.status,
      fileId: d.fileId || null,
      errorMessage: timedOut
        ? 'PDF generation timed out. Please try again.'
        : (d.errorMessage || null),
    });
  } catch(error) {
    console.error('file-job-status',error);
    return json(errorStatus(error),{error:error.message||'Could not load PDF job status.'});
  }
};
