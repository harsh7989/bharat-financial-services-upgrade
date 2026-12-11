import { createHash } from 'node:crypto';
import { db, adminAuth, FieldValue } from './shared/admin.mjs';
import { requireUser, errorStatus } from './shared/auth.mjs';
import { rateLimit } from './shared/rate-limit.mjs';
import { audit } from './shared/audit.mjs';
import { normalizeAgentType, agentTypeLabel, registrationFeeFromSettings } from './shared/agent-types.mjs';
import { json, parseJson, safeString, badRequest, methodNotAllowed } from './shared/http.mjs';

const hash = value => createHash('sha256').update(String(value).toLowerCase().trim()).digest('hex');

export default async request => {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  try {
    const user = await requireUser(request, ['unassigned', 'applicant']);
    await rateLimit(user, 'create-agent-application', 5, 60 * 60 * 1000);
    if (!user.claims.email_verified || !user.email) {
      return badRequest('Verify your email address before submitting or claiming an agent application.', 403);
    }

    const body = await parseJson(request);
    if (!body) return badRequest('Invalid application.');
    const requestedAgentType = body.agentType || 'csc';
    if (!['csc', 'sales'].includes(requestedAgentType)) return badRequest('Choose a valid agent programme.');
    const agentType = normalizeAgentType(requestedAgentType);
    const data = {
      fullName: safeString(body.fullName, 100),
      fatherName: safeString(body.fatherName, 100),
      mobile: safeString(body.mobile, 10),
      email: user.email.toLowerCase(),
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
      !/^[6-9]\d{9}$/.test(data.mobile) ||
      !data.address || !data.state || !data.district || !data.city ||
      !/^\d{6}$/.test(data.pinCode)
    ) {
      return badRequest('Complete all required fields. Check the mobile number and 6-digit PIN code.');
    }
    if (agentType === 'csc' && data.fatherName.length < 2) {
      return badRequest('Enter your father’s name for a Digital Seva Partner application.');
    }

    const authUser = await adminAuth.getUser(user.uid);
    if (['admin', 'agent'].includes(authUser.customClaims?.role)) {
      return badRequest('This account already has an assigned role. Contact support.', 409);
    }

    const alreadyLinked = await db.collection('agentApplications').where('uid', '==', user.uid).limit(1).get();
    if (!alreadyLinked.empty) {
      const existingDoc = alreadyLinked.docs[0];
      const existingApplication = existingDoc.data();
      if (normalizeAgentType(existingApplication.agentType) !== agentType) {
        return badRequest('This account is already linked to a different agent programme. Contact support before changing programme.', 409);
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
        agentType,
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      return json(200, {
        ok: true,
        applicationId: existingDoc.id,
        status: existingApplication.status || 'unknown',
        agentType,
        agentTypeLabel: agentTypeLabel(agentType),
        registrationFee: Number(existingApplication.registrationFee || 0),
        paymentRequired: existingApplication.paymentRequired !== false,
        paymentHandledExternally: Boolean(existingApplication.externalPaymentLinkId),
        externalPaymentLinkId: existingApplication.externalPaymentLinkId || null,
        existing: true,
      });
    }

    const emailKey = 'email_' + hash(data.email);
    const mobileKey = 'mobile_' + hash(data.mobile);
    const emailRef = db.collection('applicationUniqueKeys').doc(emailKey);
    const mobileRef = db.collection('applicationUniqueKeys').doc(mobileKey);
    let applicationId = null;
    let applicationStatus = '';
    let registrationFee = 0;
    let paymentRequired = false;
    let paymentHandledExternally = false;
    let claimedManualRecord = false;

    const [emailKeySnap, mobileKeySnap] = await Promise.all([emailRef.get(), mobileRef.get()]);
    if (emailKeySnap.exists || mobileKeySnap.exists) {
      const emailApplicationId = emailKeySnap.data()?.applicationId || '';
      const mobileApplicationId = mobileKeySnap.data()?.applicationId || '';
      if (!emailApplicationId || emailApplicationId !== mobileApplicationId) {
        return badRequest('Your email or mobile number is already associated with another application. Contact support to resolve it.', 409);
      }

      applicationId = emailApplicationId;
      const applicationRef = db.collection('agentApplications').doc(applicationId);
      const claimCodeHash = hash(safeString(body.claimCode, 80));
      await db.runTransaction(async tx => {
        const [freshEmailKey, freshMobileKey, freshApplication] = await Promise.all([
          tx.get(emailRef), tx.get(mobileRef), tx.get(applicationRef),
        ]);
        if (!freshEmailKey.exists || !freshMobileKey.exists ||
            freshEmailKey.data().applicationId !== applicationId ||
            freshMobileKey.data().applicationId !== applicationId ||
            !freshApplication.exists) {
          throw Object.assign(new Error('The candidate record could not be verified. Contact the administrator.'), { status: 409 });
        }

        const existing = freshApplication.data();
        if (existing.source !== 'admin_manual' || existing.accountClaimStatus !== 'pending' || existing.uid) {
          throw Object.assign(new Error('An application already exists for this email or mobile number. Sign in to the linked account or contact support.'), { status: 409 });
        }
        if (String(existing.email || '').toLowerCase() !== data.email ||
            String(existing.mobile || '') !== data.mobile ||
            normalizeAgentType(existing.agentType) !== agentType) {
          throw Object.assign(new Error('The verified email, mobile number or selected programme does not match the invitation. Contact the administrator.'), { status: 409 });
        }
        if (!body.claimCode || existing.claimCodeHash !== claimCodeHash) {
          throw Object.assign(new Error('Enter the one-time invitation code provided by Bharat Financial Services.'), { status: 403 });
        }
        const expiresAt = existing.claimCodeExpiresAt?.toMillis?.() || 0;
        if (!expiresAt || expiresAt < Date.now()) {
          throw Object.assign(new Error('This invitation code has expired. Ask the administrator to issue a new invitation.'), { status: 410 });
        }

        // Keep programme details originally entered by the administrator when
        // the candidate leaves optional fields blank during account claiming.
        const claimedData = {
          ...data,
          fatherName: data.fatherName || existing.fatherName || '',
          shopName: data.shopName || existing.shopName || '',
          businessAddress: data.businessAddress || existing.businessAddress || '',
          cscId: data.cscId || existing.cscId || '',
          bankName: data.bankName || existing.bankName || '',
          preferredTerritory: data.preferredTerritory || existing.preferredTerritory || '',
          salesExperience: data.salesExperience || existing.salesExperience || '',
        };
        const fee = Number(existing.registrationFee || 0);
        const required = existing.paymentRequired !== false && fee > 0;
        paymentHandledExternally = Boolean(existing.externalPaymentLinkId);
        const paymentVerified = !required || existing.automaticVerification?.paymentVerified === true;
        applicationStatus = paymentVerified ? 'manual_verification_pending' : 'payment_pending';
        registrationFee = fee;
        paymentRequired = required;
        claimedManualRecord = true;

        tx.update(applicationRef, {
          ...claimedData,
          agentType,
          agentTypeLabel: agentTypeLabel(agentType),
          uid: user.uid,
          accountClaimStatus: 'claimed',
          claimedAt: FieldValue.serverTimestamp(),
          status: applicationStatus,
          claimCodeHash: FieldValue.delete(),
          claimCodeExpiresAt: FieldValue.delete(),
          automaticVerification: {
            ...(existing.automaticVerification || {}),
            requiredFields: true,
            emailVerified: true,
            mobileFormatValid: true,
            duplicateCheck: true,
            paymentVerified,
            checkedAt: FieldValue.serverTimestamp(),
          },
          updatedAt: FieldValue.serverTimestamp(),
        });
        tx.create(applicationRef.collection('reviewHistory').doc(), {
          action: 'candidate_claimed_application',
          message: 'Candidate created an account with the invited email, verified it and claimed this manually created application.',
          reviewedByUid: user.uid,
          reviewedByEmail: user.email,
          createdAt: FieldValue.serverTimestamp(),
        });
      });
    } else {
      const settingsSnap = await db.collection('settings').doc('registration').get();
      registrationFee = registrationFeeFromSettings(settingsSnap.data() || {}, agentType);
      paymentRequired = registrationFee > 0;
      applicationStatus = paymentRequired ? 'payment_pending' : 'manual_verification_pending';
      const applicationRef = db.collection('agentApplications').doc();
      applicationId = applicationRef.id;

      await db.runTransaction(async tx => {
        const [freshEmailKey, freshMobileKey] = await Promise.all([tx.get(emailRef), tx.get(mobileRef)]);
        if (freshEmailKey.exists || freshMobileKey.exists) {
          throw Object.assign(new Error('An application already exists with this email or mobile number.'), { status: 409 });
        }
        tx.create(emailRef, { applicationId, createdAt: FieldValue.serverTimestamp() });
        tx.create(mobileRef, { applicationId, createdAt: FieldValue.serverTimestamp() });
        tx.create(applicationRef, {
          ...data,
          agentType,
          agentTypeLabel: agentTypeLabel(agentType),
          source: 'online',
          accountClaimStatus: 'claimed',
          uid: user.uid,
          status: applicationStatus,
          registrationFee,
          paymentRequired,
          automaticVerification: {
            requiredFields: true,
            emailVerified: true,
            mobileFormatValid: true,
            duplicateCheck: true,
            documentsUploaded: false,
            paymentVerified: !paymentRequired,
            checkedAt: FieldValue.serverTimestamp(),
          },
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        });
      });
    }

    await adminAuth.setCustomUserClaims(user.uid, {
      ...(authUser.customClaims || {}),
      role: 'applicant',
    });
    await db.collection('users').doc(user.uid).set({
      displayName: data.fullName,
      email: data.email,
      mobile: data.mobile,
      role: 'applicant',
      agentType,
      agentTypeLabel: agentTypeLabel(agentType),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });

    try {
      await audit(user, claimedManualRecord ? 'agent-application.claimed' : 'agent-application.created', 'agentApplication', applicationId, {
        agentType,
        registrationFee,
        paymentRequired,
      });
    } catch (auditError) {
      console.error('Application created/claimed but audit logging failed', auditError);
    }

    return json(claimedManualRecord ? 200 : 201, {
      ok: true,
      applicationId,
      status: applicationStatus,
      agentType,
      agentTypeLabel: agentTypeLabel(agentType),
      registrationFee,
      paymentRequired,
      paymentHandledExternally,
      claimedManualRecord,
    });
  } catch (error) {
    console.error('create-agent-application', error);
    return json(errorStatus(error), { error: error.message || 'Could not submit or claim the agent application.' });
  }
};
