import { createHash, randomBytes } from 'node:crypto';
import { db, FieldValue } from './shared/admin.mjs';
import { requireUser, errorStatus } from './shared/auth.mjs';
import { rateLimit } from './shared/rate-limit.mjs';
import { audit } from './shared/audit.mjs';
import { json, parseJson, badRequest, methodNotAllowed } from './shared/http.mjs';

const hash=value=>createHash('sha256').update(String(value).toLowerCase().trim()).digest('hex');

export default async request=>{
  if(request.method!=='POST')return methodNotAllowed('POST');
  try{
    const admin=await requireUser(request,['admin']);
    await rateLimit(admin,'admin-reset-agent-claim-code',30,60*60*1000);
    const body=await parseJson(request);
    const applicationId=String(body?.applicationId||'').trim();
    if(!/^[A-Za-z0-9_-]{10,80}$/.test(applicationId))return badRequest('Enter a valid application ID.');
    const ref=db.collection('agentApplications').doc(applicationId);
    const snap=await ref.get();
    if(!snap.exists)return badRequest('Application not found.',404);
    const application=snap.data();
    if(application.source!=='admin_manual'||application.accountClaimStatus!=='pending'||application.uid||application.status!=='account_claim_pending'){
      return badRequest('A new invitation code can only be issued for an unclaimed, administrator-created candidate record.',409);
    }

    const claimCode=randomBytes(8).toString('hex').toUpperCase();
    const claimCodeExpiresAt=new Date(Date.now()+30*24*60*60*1000);
    await ref.update({
      claimCodeHash:hash(claimCode),
      claimCodeExpiresAt,
      claimCodeIssuedAt:FieldValue.serverTimestamp(),
      claimCodeIssuedByUid:admin.uid,
      updatedAt:FieldValue.serverTimestamp(),
    });
    try {
      await audit(admin,'agent-application.claim-code-reset','agentApplication',applicationId);
    } catch (auditError) {
      console.error('Invitation code reissued but audit logging failed',auditError);
    }
    return json(200,{ok:true,applicationId,fullName:application.fullName,email:application.email,mobile:application.mobile,agentTypeLabel:application.agentTypeLabel||'Agent Partner',claimCode,claimCodeExpiresAt:claimCodeExpiresAt.toISOString()});
  }catch(error){
    console.error('admin-reset-agent-claim-code',error);
    return json(errorStatus(error),{error:error.message||'Could not issue a new invitation code.'});
  }
};
