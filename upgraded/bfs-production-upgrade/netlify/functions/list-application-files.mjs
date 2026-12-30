import { db } from './shared/admin.mjs';
import { requireUser,getApplicationForUser,errorStatus } from './shared/auth.mjs';
import { json,methodNotAllowed } from './shared/http.mjs';
export default async(request)=>{
 if(request.method!=='GET')return methodNotAllowed('GET');
 try{
  const user=await requireUser(request, ['admin','applicant','staff']);const url=new URL(request.url);const applicationId=url.searchParams.get('applicationId');
  let ref;
  if(user.role==='admin'){
   ref=db.collection('agentApplications').doc(String(applicationId||''));
   const snap=await ref.get();
   if(!snap.exists)return json(403,{error:'Application access denied.'});
  }else if(user.role==='applicant'){
   ref=db.collection('agentApplications').doc(String(applicationId||''));
   const snap=await ref.get();
   if(!snap.exists||snap.data().uid!==user.uid)return json(403,{error:'Application access denied.'});
  }else if(user.role==='staff'){
   const scoped=await getApplicationForUser(user,applicationId,'files.read');
   ref=scoped.ref;
  }else return json(403,{error:'Application access denied.'});
  const files=await ref.collection('documents').orderBy('uploadedAt','desc').get();
  return json(200,{items:files.docs.filter(d=>d.data().deletionStatus!=='deleting').map(d=>{const {objectKey,...safe}=d.data();return {...safe,fileId:d.id,uploadedAt:d.data().uploadedAt?.toMillis?.()||null};})});
 }catch(error){console.error('list-application-files',error);return json(errorStatus(error),{error:error.message||'Could not list application files.'});}
};
