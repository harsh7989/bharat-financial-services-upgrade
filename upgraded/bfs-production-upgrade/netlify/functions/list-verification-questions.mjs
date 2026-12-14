import { db } from './shared/admin.mjs';
import { requireUser, errorStatus } from './shared/auth.mjs';
import { json, methodNotAllowed } from './shared/http.mjs';
export default async (request) => {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  try {
    await requireUser(request, ['admin','staff']);
    const url=new URL(request.url);
    const includeDisabled=url.searchParams.get('includeDisabled')==='1';
    const snap = includeDisabled ? await db.collection('verificationQuestions').get() : await db.collection('verificationQuestions').where('active','==',true).get();
    const items = snap.docs.map(d => ({ id:d.id, ...d.data() })).sort((a,b)=>(a.order||0)-(b.order||0));
    return json(200, { items });
  } catch (error) {
    console.error('list-verification-questions',error);
    return json(errorStatus(error), { error:error.message||'Could not load questions.' });
  }
};
