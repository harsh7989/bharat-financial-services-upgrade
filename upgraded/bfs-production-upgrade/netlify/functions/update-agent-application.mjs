import { db, FieldValue } from './shared/admin.mjs';
import { requireUser, errorStatus } from './shared/auth.mjs';
import { json, parseJson, safeString, badRequest, methodNotAllowed } from './shared/http.mjs';
export default async (request)=>{
 if(request.method!=='PATCH')return methodNotAllowed('PATCH');
 try{
  const user=await requireUser(request,['applicant']);
  const body=await parseJson(request);if(!body)return badRequest('Invalid application details.');
  const snap=await db.collection('agentApplications').where('uid','==',user.uid).limit(1).get();
  if(snap.empty)return badRequest('Application not found.',404);
  const ref=snap.docs[0].ref;const old=snap.docs[0].data();
  if(old.status!=='additional_information_requested')return badRequest('The administrator has not requested additional information.',409);
  const patch={
   fullName:safeString(body.fullName,100),fatherName:safeString(body.fatherName,100),mobile:safeString(body.mobile,10),
   address:safeString(body.address,300),state:safeString(body.state,80),district:safeString(body.district,80),city:safeString(body.city,80),pinCode:safeString(body.pinCode,6),
   shopName:safeString(body.shopName,120),businessAddress:safeString(body.businessAddress,300),cscId:safeString(body.cscId,60),
   bankName:safeString(body.bankName,120),preferredTerritory:safeString(body.preferredTerritory,120),salesExperience:safeString(body.salesExperience,500),
  };
  const isCscApplication = old.agentType !== 'sales';
  if(patch.fullName.length<2||(isCscApplication&&patch.fatherName.length<2)||!/^[6-9]\d{9}$/.test(patch.mobile)||!patch.address||!patch.state||!patch.district||!patch.city||!/^\d{6}$/.test(patch.pinCode))return badRequest('Complete all required application fields.');
  // Email and mobile identity keys are immutable after payment to avoid duplicate identity records.
  if(patch.mobile!==old.mobile)return badRequest('Mobile number changes require manual admin assistance.');
  const historyRef=ref.collection('reviewHistory').doc();
  await db.runTransaction(async tx=>{
   const fresh=await tx.get(ref);
   if(!fresh.exists||fresh.data().status!=='additional_information_requested')throw Object.assign(new Error('The application status changed. Refresh and try again.'),{status:409});
   tx.update(ref,{...patch,status:'manual_verification_pending',additionalInformationRequest:'',updatedAt:FieldValue.serverTimestamp()});
   tx.create(historyRef,{action:'applicant_updated',message:'Applicant submitted the requested information.',reviewedByUid:user.uid,reviewedByEmail:user.email,createdAt:FieldValue.serverTimestamp()});
   tx.create(db.collection('notifications').doc(),{recipientRole:'admin',title:'Applicant updated details',message:`${patch.fullName} updated application information.`,applicationId:snap.docs[0].id,createdAt:FieldValue.serverTimestamp(),read:false});
  });
  return json(200,{ok:true,status:'manual_verification_pending'});
 }catch(error){console.error('update-agent-application',error);return json(errorStatus(error),{error:error.message||'Could not update application.'});}
};
