import { db } from './shared/admin.mjs';
import { requireUser, getLeadForUser, errorStatus } from './shared/auth.mjs';
import { json, methodNotAllowed } from './shared/http.mjs';
export default async (request) => {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  try {
    const user=await requireUser(request,['admin']);
    const url=new URL(request.url); const jobId=url.searchParams.get('jobId'); const leadId=url.searchParams.get('leadId');
    await getLeadForUser(user,leadId);
    const snap=await db.collection('fileJobs').doc(String(jobId||'')).get();
    if (!snap.exists || snap.data().leadId!==leadId || snap.data().createdByUid!==user.uid) return json(404,{error:'PDF job not found.'});
    const d=snap.data();
    return json(200,{status:d.status,fileId:d.fileId||null,errorMessage:d.errorMessage||null});
  } catch(error) {
    console.error('file-job-status',error);
    return json(errorStatus(error),{error:error.message||'Could not load PDF job status.'});
  }
};
