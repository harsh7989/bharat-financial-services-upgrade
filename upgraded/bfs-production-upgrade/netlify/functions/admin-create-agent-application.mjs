import { createHash, randomBytes } from 'node:crypto';
import { db, adminAuth, FieldValue } from './shared/admin.mjs';
import { requireUser, errorStatus } from './shared/auth.mjs';
import { rateLimit } from './shared/rate-limit.mjs';
import { audit } from './shared/audit.mjs';
import { normalizeAgentType, agentTypeLabel, registrationFeeFromSettings } from './shared/agent-types.mjs';
import { assertApplicationTypeAccess } from './shared/staff-access.mjs';
import { json, parseJson, safeString, badRequest, methodNotAllowed } from './shared/http.mjs';

const hash = value => createHash('sha256').update(String(value).toLowerCase().trim()).digest('hex');

export default async request => {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  try {
    const admin = await requireUser(request, ['admin','staff']);
    await rateLimit(admin, 'admin-create-agent-application', 20, 60 * 60 * 1000);
    const body = await parseJson(request);
    if (!body) return badRequest('Enter the candidate details.');

    const requestedAgentType = body.agentType || 'csc';
    if (!['csc', 'sales'].includes(requestedAgentType)) return badRequest('Choose a valid agent programme.');
    const agentType = normalizeAgentType(requestedAgentType);
    await assertApplicationTypeAccess(admin, agentType);
    const data = {
      fullName: safeString(body.fullName, 100),
      fatherName: safeString(body.fatherName, 100),
      email: safeString(body.email, 160).toLowerCase(),
      mobile: safeString(body.mobile, 10),
      address: safeString(body.address, 300),
      state: safeString(body.state, 80),
      district: safeString(body.district, 80),
      city: safeString(body.city, 80),
      pinCode: safeString(body.pinCode, 6),
      shopName: safeString(body.shopName, 120),
      businessAddress: safeString(body.businessAddress, 300),
      cscId: safeString(body.cscId, 60),
      bankName: safeString(body.bankName, 120),
      preferredTerritory: safeString(body.preferredTerritory, 120),
      salesExperience: safeString(body.salesExperience, 500),
    };

    if (
      data.fullName.length < 2 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email) ||
      !/^[6-9]\d{9}$/.test(data.mobile) ||
      !data.address || !data.state || !data.district || !data.city ||
      !/^\d{6}$/.test(data.pinCode)
    ) {
      return badRequest('Enter a valid name, email, 10-digit Indian mobile number, complete address and 6-digit PIN code.');
    }
    if (agentType === 'csc' && data.fatherName.length < 2) {
      return badRequest('Enter the candidate’s father’s name for a Digital Seva Partner application.');
    }

    try {
      const authCandidate = await adminAuth.getUserByEmail(data.email);
      const existingRole = authCandidate.customClaims?.role || 'unassigned';
      if (['admin', 'agent'].includes(existingRole)) {
        return badRequest('This email already belongs to an active BFS administrator or agent. Use the existing account instead of creating a second candidate record.', 409);
      }
    } catch (authError) {
      if (authError.code !== 'auth/user-not-found') throw authError;
    }

    const settingsSnap = await db.collection('settings').doc('registration').get();
    const registrationFee = registrationFeeFromSettings(settingsSnap.data() || {}, agentType);
    const paymentRequired = registrationFee > 0;
    const applicationRef = db.collection('agentApplications').doc();
    const emailKey = 'email_' + hash(data.email);
    const mobileKey = 'mobile_' + hash(data.mobile);
    const emailRef = db.collection('applicationUniqueKeys').doc(emailKey);
    const mobileRef = db.collection('applicationUniqueKeys').doc(mobileKey);

    // The one-time claim code is returned to the admin only. Only its hash is stored.
    const claimCode = randomBytes(8).toString('hex').toUpperCase();
    const claimCodeHash = hash(claimCode);
    const now = Date.now();

    await db.runTransaction(async tx => {
      const [emailSnap, mobileSnap] = await Promise.all([tx.get(emailRef), tx.get(mobileRef)]);
      if (emailSnap.exists || mobileSnap.exists) {
        const existingId = emailSnap.data()?.applicationId || mobileSnap.data()?.applicationId || '';
        throw Object.assign(
          new Error(existingId
            ? 'A candidate application already exists for this email or mobile number. Open that existing record instead of creating a duplicate.'
            : 'A candidate application already exists for this email or mobile number.'),
          { status: 409, applicationId: existingId }
        );
      }

      tx.create(emailRef, { applicationId: applicationRef.id, createdAt: FieldValue.serverTimestamp() });
      tx.create(mobileRef, { applicationId: applicationRef.id, createdAt: FieldValue.serverTimestamp() });
      tx.create(applicationRef, {
        ...data,
        agentType,
        agentTypeLabel: agentTypeLabel(agentType),
        source: 'admin_manual',
        accountClaimStatus: 'pending',
        claimCodeHash,
        claimCodeExpiresAt: new Date(now + 30 * 24 * 60 * 60 * 1000),
        status: 'account_claim_pending',
        registrationFee,
        paymentRequired,
        automaticVerification: {
          requiredFields: true,
          emailVerified: false,
          mobileFormatValid: true,
          duplicateCheck: true,
          documentsUploaded: false,
          paymentVerified: !paymentRequired,
          checkedAt: FieldValue.serverTimestamp(),
        },
        createdByUid: admin.uid,
        createdByEmail: admin.email,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
    });

    try {
      await audit(admin, 'agent-application.manually-created', 'agentApplication', applicationRef.id, {
        agentType,
        registrationFee,
        paymentRequired,
      });
    } catch (auditError) {
      console.error('Manual application created but audit logging failed', auditError);
    }

    return json(201, {
      ok: true,
      applicationId: applicationRef.id,
      fullName: data.fullName,
      email: data.email,
      mobile: data.mobile,
      agentType,
      agentTypeLabel: agentTypeLabel(agentType),
      registrationFee,
      paymentRequired,
      status: 'account_claim_pending',
      claimCode,
      claimCodeExpiresAt: new Date(now + 30 * 24 * 60 * 60 * 1000).toISOString(),
    });
  } catch (error) {
    console.error('admin-create-agent-application', error);
    return json(errorStatus(error), {
      error: error.message || 'Could not create the candidate application.',
      ...(error.applicationId ? { applicationId: error.applicationId } : {}),
    });
  }
};
