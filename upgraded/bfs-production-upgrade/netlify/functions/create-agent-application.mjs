import { createHash } from 'node:crypto';
import { db, adminAuth, FieldValue } from './shared/admin.mjs';
import { requireUser, errorStatus } from './shared/auth.mjs';
import { rateLimit } from './shared/rate-limit.mjs';
import { audit } from './shared/audit.mjs';
import { json, parseJson, safeString, badRequest, methodNotAllowed } from './shared/http.mjs';

const hash = value => createHash('sha256').update(value.toLowerCase().trim()).digest('hex');
export default async (request) => {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  try {
    const user = await requireUser(request, ['unassigned','applicant']);
    await rateLimit(user,'create-agent-application',3,60*60*1000);
    if (!user.claims.email_verified) return badRequest('Verify your email address before submitting an agent application.', 403);
    const body = await parseJson(request);
    if (!body) return badRequest('Invalid application.');
    const data = {
      fullName: safeString(body.fullName, 100), fatherName: safeString(body.fatherName, 100),
      mobile: safeString(body.mobile, 10), email: user.email.toLowerCase(),
      address: safeString(body.address, 300), state: safeString(body.state, 80),
      district: safeString(body.district, 80), city: safeString(body.city, 80),
      pinCode: safeString(body.pinCode, 6), shopName: safeString(body.shopName, 120),
      businessAddress: safeString(body.businessAddress, 300), cscId: safeString(body.cscId, 60),
    };
    if (data.fullName.length < 2 || data.fatherName.length < 2 || !/^[6-9]\d{9}$/.test(data.mobile) || !data.address || !data.state || !data.district || !data.city || !/^\d{6}$/.test(data.pinCode)) {
      return badRequest('Complete all required fields. Check the mobile number and 6-digit PIN code.');
    }
    const existing = await db.collection('agentApplications').where('uid','==',user.uid).limit(1).get();
    if (!existing.empty) {
      const existingDoc = existing.docs[0];
      const existingApplication = existingDoc.data();

      if (existingApplication.status !== 'payment_pending') {
        return json(409, {
          error: 'An application already exists for this account. Sign in to view its status.',
          applicationId: existingDoc.id,
          status: existingApplication.status || 'unknown',
        });
      }

      const authUser = await adminAuth.getUser(user.uid);
      if (['admin', 'agent'].includes(authUser.customClaims?.role)) {
        return badRequest('This account already has an assigned role. Contact support.', 409);
      }

      await adminAuth.setCustomUserClaims(user.uid, {
        ...(authUser.customClaims || {}),
        role: 'applicant',
      });

      await db.collection('users').doc(user.uid).set({
        displayName: existingApplication.fullName || data.fullName,
        email: existingApplication.email || data.email,
        mobile: existingApplication.mobile || data.mobile,
        role: 'applicant',
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });

      return json(200, {
        ok: true,
        applicationId: existingDoc.id,
        status: 'payment_pending',
        existing: true,
      });
    }
    const mobileKey = `mobile_${hash(data.mobile)}`;
    const emailKey = `email_${hash(data.email)}`;
    const applicationRef = db.collection('agentApplications').doc();
    await db.runTransaction(async tx => {
      const mobileRef = db.collection('applicationUniqueKeys').doc(mobileKey);
      const emailRef = db.collection('applicationUniqueKeys').doc(emailKey);
      const [mobileSnap, emailSnap] = await Promise.all([tx.get(mobileRef), tx.get(emailRef)]);
      if (mobileSnap.exists || emailSnap.exists) throw Object.assign(new Error('An application already exists with this mobile number or email.'), { status: 409 });
      tx.create(mobileRef, { applicationId: applicationRef.id, createdAt: FieldValue.serverTimestamp() });
      tx.create(emailRef, { applicationId: applicationRef.id, createdAt: FieldValue.serverTimestamp() });
      tx.create(applicationRef, {
        ...data, uid: user.uid, status: 'payment_pending',
        automaticVerification: { requiredFields: true, emailVerified: true, mobileFormatValid: true, duplicateCheck: true, documentsUploaded: false, paymentVerified: false, checkedAt: FieldValue.serverTimestamp() },
        createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
      });
    });
    const authUser = await adminAuth.getUser(user.uid);
    await adminAuth.setCustomUserClaims(user.uid, { ...(authUser.customClaims || {}), role: 'applicant' });
    await db.collection('users').doc(user.uid).set({ displayName: data.fullName, email: data.email, mobile: data.mobile, role: 'applicant', updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    try {
      await audit(user, 'agent-application.created', 'agentApplication', applicationRef.id);
    } catch (auditError) {
      console.error('Application created but audit logging failed', auditError);
    }
    return json(201, { ok: true, applicationId: applicationRef.id, status: 'payment_pending' });
  } catch (error) {
    console.error('create-agent-application', error);
    return json(errorStatus(error), { error: error.message || 'Could not submit application.' });
  }
};
