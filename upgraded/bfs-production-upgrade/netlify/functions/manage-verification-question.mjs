import { db, FieldValue } from './shared/admin.mjs';
import { requireUser, errorStatus } from './shared/auth.mjs';
import { audit } from './shared/audit.mjs';
import { json, parseJson, safeString, badRequest, methodNotAllowed } from './shared/http.mjs';
export default async (request) => {
  if (!['POST','PATCH','DELETE'].includes(request.method)) return methodNotAllowed('POST, PATCH, DELETE');
  try {
    const user=await requireUser(request, ['admin','staff']);
    const body=await parseJson(request);
    if (!body) return badRequest('Invalid question data.');
    const id=safeString(body.id,60).replace(/[^a-zA-Z0-9_-]/g,'_');
    if (request.method==='DELETE') {
      if (!id) return badRequest('Question ID is required.');
      await db.collection('verificationQuestions').doc(id).update({active:false,updatedAt:FieldValue.serverTimestamp()});
      await audit(user,'verification-question.disabled','verificationQuestion',id);
      return json(200,{ok:true});
    }
    const label=safeString(body.label,220);
    const options=Array.isArray(body.options)?body.options.map(v=>safeString(v,100)).filter(Boolean).slice(0,12):[];
    if (!label || options.length<2 || options.length>12) return badRequest('A question and between 2 and 12 predefined answer options are required.');
    const docId=id || `q_${Date.now().toString(36)}`;
    const order=Math.max(1,Math.min(1000,Number(body.order)||100));
    await db.collection('verificationQuestions').doc(docId).set({label,options,active:body.active!==false,order,updatedAt:FieldValue.serverTimestamp()},{merge:true});
    await audit(user,'verification-question.saved','verificationQuestion',docId);
    return json(200,{ok:true,id:docId});
  } catch(error) {
    console.error('manage-verification-question',error);
    return json(errorStatus(error),{error:error.message||'Could not save question.'});
  }
};
