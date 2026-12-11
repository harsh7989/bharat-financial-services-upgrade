import { randomBytes } from 'node:crypto';
import { db, adminAuth, FieldValue } from './shared/admin.mjs';
import { requireUser, errorStatus } from './shared/auth.mjs';
import { audit } from './shared/audit.mjs';
import { sendEmail } from './shared/email.mjs';
import { rateLimit } from './shared/rate-limit.mjs';
import { reconcileCashfreePaymentLink } from './shared/cashfree-payment-links.mjs';
import { json, parseJson, safeString, badRequest, methodNotAllowed } from './shared/http.mjs';

export default async request => {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  try {
    const admin = await requireUser(request, ['admin']);
    await rateLimit(admin, 'review-agent-application', 100, 60 * 60 * 1000);
    const body = await parseJson(request);
    const applicationId = safeString(body?.applicationId, 100);
    const action = body?.action;
    if (!applicationId || !['approve', 'reject', 'request_info'].includes(action)) {
      return badRequest('Invalid application review action.');
    }

    const appRef = db.collection('agentApplications').doc(applicationId);
    const initialSnap = await appRef.get();
    if (!initialSnap.exists) return badRequest('Application not found.', 404);
    const initialApp = initialSnap.data();
    let paymentRef = null;
    let externalPaymentRef = null;

    if (initialApp.externalPaymentLinkId) {
      const linkId = String(initialApp.externalPaymentLinkId);
      externalPaymentRef = db.collection('externalPaymentLinks').doc(linkId);
      const externalPaymentSnap = await externalPaymentRef.get();
      if (
        !externalPaymentSnap.exists ||
        externalPaymentSnap.data().targetType !== 'application' ||
        externalPaymentSnap.data().targetId !== applicationId
      ) {
        return badRequest('The external Cashfree payment link is not correctly associated with this application.', 409);
      }

      const externalPayment = externalPaymentSnap.data();
      const verified = await reconcileCashfreePaymentLink({
        linkId,
        targetType: 'application',
        targetId: applicationId,
        expectedAmount: Number(externalPayment.expectedAmount),
        allowCreate: false,
      });
      if (!verified.targetPaymentVerified || verified.duplicatePayment || verified.status !== 'PAID') {
        return badRequest('Cashfree has not confirmed a complete payment at least equal to the expected registration fee. Refresh and sync the payment before review.', 409);
      }
    } else {
      if (!initialApp.currentOrderId) return badRequest('A verified Cashfree payment is required before review.', 409);
      paymentRef = db.collection('payments').doc(initialApp.currentOrderId);
      const paymentSnap = await paymentRef.get();
      const payment = paymentSnap.data();
      if (!paymentSnap.exists || payment.status !== 'SUCCESS' || payment.applicationId !== applicationId || payment.uid !== initialApp.uid) {
        return badRequest('The application payment has not been independently verified.', 409);
      }
    }

    const historyRef = appRef.collection('reviewHistory').doc();
    let notification = null;
    let subject = '';
    let emailText = '';
    let approvedAgentId = null;

    if (action === 'request_info') {
      const message = safeString(body.message, 1000);
      if (!message) return badRequest('Enter the additional information required.');
      await db.runTransaction(async tx => {
        const fresh = await tx.get(appRef);
        if (!fresh.exists || !['manual_verification_pending', 'additional_information_requested'].includes(fresh.data().status)) {
          throw Object.assign(new Error('This application is no longer awaiting review.'), { status: 409 });
        }
        tx.update(appRef, {
          status: 'additional_information_requested', additionalInformationRequest: message,
          updatedAt: FieldValue.serverTimestamp(),
        });
        tx.create(historyRef, {
          action, message, reviewedByUid: admin.uid, reviewedByEmail: admin.email,
          createdAt: FieldValue.serverTimestamp(),
        });
        notification = {
          recipientUid: initialApp.uid, title: 'Additional information requested',
          message, applicationId, createdAt: FieldValue.serverTimestamp(), read: false,
        };
        tx.create(db.collection('notifications').doc(), notification);
      });
      subject = 'Bharat Financial Services — information requested';
      emailText = `Additional information is required for your Bharat Financial Services application:\n\n${message}`;
    } else if (action === 'reject') {
      const reason = safeString(body.reason, 1000);
      if (!reason) return badRequest('A rejection reason is required.');
      await db.runTransaction(async tx => {
        const fresh = await tx.get(appRef);
        if (!fresh.exists || !['manual_verification_pending', 'additional_information_requested'].includes(fresh.data().status)) {
          throw Object.assign(new Error('Only applications awaiting manual review can be rejected.'), { status: 409 });
        }
        tx.update(appRef, {
          status: 'rejected', rejectionReason: reason, reviewedByUid: admin.uid,
          reviewedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
        });
        tx.create(historyRef, {
          action, reason, reviewedByUid: admin.uid, reviewedByEmail: admin.email,
          createdAt: FieldValue.serverTimestamp(),
        });
        notification = {
          recipientUid: initialApp.uid, title: 'Agent application rejected',
          message: reason, applicationId, createdAt: FieldValue.serverTimestamp(), read: false,
        };
        tx.create(db.collection('notifications').doc(), notification);
      });
      subject = 'Bharat Financial Services — application decision';
      emailText = `Your Bharat Financial Services CSC Agent application was not approved. Reason: ${reason}`;
    } else {
      // Manual review requires at least one supporting document before activation.
      const documents = await appRef.collection('documents').limit(1).get();
      if (documents.empty) {
        return badRequest('At least one supporting document must be uploaded before approval. Use Request info to ask the applicant for documents.', 409);
      }

      const applicantAuth = await adminAuth.getUser(initialApp.uid);
      approvedAgentId = `BFS-AGT-${Date.now().toString(36).toUpperCase()}-${randomBytes(2).toString('hex').toUpperCase()}`;
      const agentProfileRef = db.collection('agentProfiles').doc(initialApp.uid);
      const userProfileRef = db.collection('users').doc(initialApp.uid);

      await db.runTransaction(async tx => {
        const paymentRecordRef = paymentRef || externalPaymentRef;
        const [freshApp, freshPayment] = await Promise.all([tx.get(appRef), tx.get(paymentRecordRef)]);
        if (
          !freshApp.exists ||
          freshApp.data().status !== 'manual_verification_pending' ||
          (!paymentRef && freshApp.data().externalPaymentLinkId !== initialApp.externalPaymentLinkId)
        ) {
          throw Object.assign(new Error('The application or its payment source changed. Refresh the application before approving.'), { status: 409 });
        }
        if (paymentRef) {
          if (!freshPayment.exists || freshPayment.data().status !== 'SUCCESS' || freshPayment.data().applicationId !== applicationId || freshPayment.data().uid !== initialApp.uid) {
            throw Object.assign(new Error('The verified Cashfree order has changed. Refresh the application before approving.'), { status: 409 });
          }
        } else {
          const externalPayment = freshPayment.exists ? freshPayment.data() : {};
          if (
            !freshPayment.exists ||
            externalPayment.targetType !== 'application' ||
            externalPayment.targetId !== applicationId ||
            externalPayment.status !== 'PAID' ||
            Number(externalPayment.amountPaid || 0) + 0.01 < Number(externalPayment.expectedAmount || 0)
          ) {
            throw Object.assign(new Error('The external Cashfree payment link is no longer fully verified. Sync the payment again before approving.'), { status: 409 });
          }
        }
        tx.update(appRef, {
          status: 'approved', agentId: approvedAgentId, reviewedByUid: admin.uid,
          reviewedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
          automaticVerification: { ...(freshApp.data().automaticVerification || {}), documentsUploaded: true },
        });
        tx.create(historyRef, {
          action, agentId: approvedAgentId, reviewedByUid: admin.uid,
          reviewedByEmail: admin.email, createdAt: FieldValue.serverTimestamp(),
        });
        tx.set(agentProfileRef, {
          uid: initialApp.uid, agentId: approvedAgentId, applicationId,
          displayName: initialApp.fullName, email: initialApp.email, mobile: initialApp.mobile,
          status: 'active', createdAt: FieldValue.serverTimestamp(),
        });
        tx.set(userProfileRef, {
          role: 'agent', agentType: 'csc', agentId: approvedAgentId,
          displayName: initialApp.fullName, email: initialApp.email,
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
      });

      // Custom claims are assigned only after the paid application is committed as approved.
      try {
        await adminAuth.setCustomUserClaims(initialApp.uid, {
          ...(applicantAuth.customClaims || {}), role: 'agent', agentType: 'csc', agentId: approvedAgentId,
        });
      } catch (claimError) {
        // Compensate if Firebase Auth cannot activate the account. Keep applicant access intact.
        await db.runTransaction(async tx => {
          const fresh = await tx.get(appRef);
          if (fresh.exists && fresh.data().agentId === approvedAgentId) {
            tx.update(appRef, {
              status: 'manual_verification_pending', agentId: FieldValue.delete(),
              reviewedByUid: FieldValue.delete(), reviewedAt: FieldValue.delete(),
              activationError: 'Custom role assignment failed; admin retry required.',
              updatedAt: FieldValue.serverTimestamp(),
            });
            tx.delete(agentProfileRef);
            tx.set(userProfileRef, { role: 'applicant', updatedAt: FieldValue.serverTimestamp() }, { merge: true });
            tx.create(appRef.collection('reviewHistory').doc(), {
              action: 'activation_failed', message: 'Firebase role assignment failed; admin retry required.',
              reviewedByUid: admin.uid, reviewedByEmail: admin.email, createdAt: FieldValue.serverTimestamp(),
            });
          }
        });
        throw Object.assign(new Error('Application review saved, but account activation failed. The application was returned to the review queue; retry after checking Firebase Auth.'), { status: 503, cause: claimError });
      }

      notification = {
        recipientUid: initialApp.uid, title: 'CSC Agent application approved',
        message: `Congratulations! Your Agent ID is ${approvedAgentId}. Sign out and sign in again to refresh your agent access.`,
        applicationId, createdAt: FieldValue.serverTimestamp(), read: false,
      };
      try {
        await db.collection('notifications').add(notification);
      } catch (notificationError) {
        console.error('Application approved but applicant notification could not be saved', notificationError);
      }
      subject = 'Bharat Financial Services — application approved';
      emailText = `Congratulations ${initialApp.fullName}! Your Bharat Financial Services CSC Agent application has been approved. Your Agent ID is ${approvedAgentId}. Please sign out and sign in again to access the agent dashboard.`;
    }

    try {
      await audit(admin, `agent-application.${action}`, 'agentApplication', applicationId);
    } catch (auditError) {
      console.error('Application review committed but audit log write failed', auditError);
    }
    await sendEmail({ to: initialApp.email, name: initialApp.fullName, subject, text: emailText });
    return json(200, { ok: true, action, ...(approvedAgentId ? { agentId: approvedAgentId } : {}) });
  } catch (error) {
    console.error('review-agent-application', error);
    return json(errorStatus(error), { error: error.message || 'Could not process application review.' });
  }
};
