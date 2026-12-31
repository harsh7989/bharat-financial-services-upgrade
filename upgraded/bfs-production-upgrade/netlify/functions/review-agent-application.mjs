import { randomBytes } from 'node:crypto';
import { db, adminAuth, FieldValue } from './shared/admin.mjs';
import { requireUser, getApplicationForUser, errorStatus } from './shared/auth.mjs';
import { audit } from './shared/audit.mjs';
import { sendEmail } from './shared/email.mjs';
import { rateLimit } from './shared/rate-limit.mjs';
import { normalizeAgentType, agentTypeLabel } from './shared/agent-types.mjs';
import { assertApplicationTypeAccess } from './shared/staff-access.mjs';
import { assertCurrentStaffApplicationReview } from './shared/access-control.mjs';
import { json, parseJson, safeString, badRequest, methodNotAllowed } from './shared/http.mjs';

function assertReviewerCurrent(admin, application, accessSnapshot, roleSnapshot, ownerMarkerSnapshot) {
  if (admin.role === 'staff') {
    if (!accessSnapshot?.exists || !roleSnapshot?.exists) {
      throw Object.assign(new Error('Your staff access has changed. Sign in again.'), { status: 403 });
    }
    assertCurrentStaffApplicationReview(
      admin,
      accessSnapshot.data(),
      { id: roleSnapshot.id, ...roleSnapshot.data() },
      application,
      'applications.review',
    );
  } else if (admin.role === 'admin' && ownerMarkerSnapshot?.data()?.uid !== admin.uid) {
    throw Object.assign(new Error('System Owner access changed. Sign in again.'), { status: 403 });
  }
}

export default async request => {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  try {
    const admin = await requireUser(request, ['admin', 'staff']);
    await rateLimit(admin, 'review-agent-application', 100, 60 * 60 * 1000);
    const body = await parseJson(request);
    const applicationId = safeString(body?.applicationId, 100);
    const action = body?.action;
    if (!applicationId || !['approve', 'reject', 'request_info'].includes(action)) {
      return badRequest('Invalid application review action.');
    }

    const { ref: appRef, application: initialApp } = await getApplicationForUser(admin, applicationId, 'applications.review');
    const isAdmin = admin.role === 'admin';
    const isUnclaimed = !initialApp.uid || initialApp.accountClaimStatus === 'pending';
    // System Owner may request info/documents anytime without being locked by claim state.
    // Approval always requires a claimed Firebase account so agent custom claims can be issued.
    if (isUnclaimed && !(isAdmin && action === 'request_info')) {
      return badRequest('The candidate must create an account, verify the invited email and claim this application before it can be reviewed or approved.', 409);
    }

    if (admin.role === 'staff' && action === 'approve' && admin.staffRole?.permissions?.['files.read'] !== true) {
      return badRequest('Viewing supporting documents is required before approving an application.', 403);
    }
    const agentType = normalizeAgentType(initialApp.agentType);
    await assertApplicationTypeAccess(admin, agentType);
    const typeLabel = agentTypeLabel(agentType);
    const paymentRequired = initialApp.paymentRequired !== undefined
      ? Boolean(initialApp.paymentRequired)
      : Number(initialApp.registrationFee ?? 499) > 0;
    let paymentRef = null;
    let externalPaymentRef = null;

    // Approval requires a verified Direct UPI payment only when this programme has a fee.
    if (action === 'approve' && paymentRequired) {
      const upiOrderId = String(initialApp.upiOrderId || initialApp.paymentOrderId || initialApp.currentOrderId || '').trim();
      if (!upiOrderId) {
        return badRequest('A verified Direct UPI payment is required before approval.', 409);
      }
      paymentRef = db.collection('upiOrders').doc(upiOrderId);
      const upiSnap = await paymentRef.get();
      if (!upiSnap.exists) {
        return badRequest('The Direct UPI payment record for this application could not be found.', 409);
      }
      const upiOrder = upiSnap.data();
      const expectedFee = Number(initialApp.registrationFee ?? 0);
      if (
        upiOrder.status !== 'PAID_VERIFIED' ||
        upiOrder.targetType !== 'application' ||
        upiOrder.targetId !== applicationId ||
        Number(upiOrder.amountPaid || 0) + 0.01 < expectedFee
      ) {
        return badRequest('Direct UPI payment has not been verified for the full registration fee yet.', 409);
      }
    }

    const historyRef = appRef.collection('reviewHistory').doc();
    const reviewerAccessRef = admin.role === 'staff' ? db.collection('staffAccess').doc(admin.uid) : null;
    const reviewerRoleRef = admin.role === 'staff' ? db.collection('staffRoles').doc(admin.staffRoleId) : null;
    const reviewerOwnerMarkerRef = admin.role === 'admin' ? db.collection('settings').doc('adminBootstrap') : null;
    let notification = null;
    let subject = '';
    let emailText = '';
    let approvedAgentId = null;

    if (action === 'request_info') {
      const message = safeString(body.message, 1000);
      if (!message) return badRequest('Enter the additional information required.');
      const allowedRequestStatuses = isAdmin
        ? ['payment_pending', 'manual_verification_pending', 'additional_information_requested']
        : ['manual_verification_pending', 'additional_information_requested'];
      await db.runTransaction(async tx => {
        const reads = [tx.get(appRef)];
        if (reviewerAccessRef) reads.push(tx.get(reviewerAccessRef), tx.get(reviewerRoleRef));
        if (reviewerOwnerMarkerRef) reads.push(tx.get(reviewerOwnerMarkerRef));
        const snapshots = await Promise.all(reads);
        const fresh = snapshots[0];
        const accessSnapshot = reviewerAccessRef ? snapshots[1] : null;
        const roleSnapshot = reviewerRoleRef ? snapshots[2] : null;
        const ownerMarkerSnapshot = reviewerOwnerMarkerRef ? snapshots[1] : null;
        if (!fresh.exists
          || normalizeAgentType(fresh.data().agentType) !== agentType
          || (!isAdmin && (fresh.data().uid !== initialApp.uid || fresh.data().accountClaimStatus === 'pending'))
          || !allowedRequestStatuses.includes(fresh.data().status)) {
          throw Object.assign(new Error('This application is no longer awaiting review or its candidate details changed.'), { status: 409 });
        }
        assertReviewerCurrent(admin, fresh.data(), accessSnapshot, roleSnapshot, ownerMarkerSnapshot);
        tx.update(appRef, {
          status: 'additional_information_requested',
          additionalInformationRequest: message,
          updatedAt: FieldValue.serverTimestamp(),
        });
        tx.create(historyRef, {
          action, message, reviewedByUid: admin.uid, reviewedByEmail: admin.email,
          createdAt: FieldValue.serverTimestamp(),
        });
        if (fresh.data().uid) {
          notification = {
            recipientUid: fresh.data().uid, title: 'Additional information requested',
            message, applicationId, createdAt: FieldValue.serverTimestamp(), read: false,
          };
          tx.create(db.collection('notifications').doc(), notification);
        }
      });
      subject = 'Bharat Financial Services — ' + typeLabel + ' application information requested';
      emailText = `Additional information is required for your Bharat Financial Services application:\n\n${message}`;
    } else if (action === 'reject') {
      const reason = safeString(body.reason, 1000);
      if (!reason) return badRequest('A rejection reason is required.');
      await db.runTransaction(async tx => {
        const reads = [tx.get(appRef)];
        if (reviewerAccessRef) reads.push(tx.get(reviewerAccessRef), tx.get(reviewerRoleRef));
        if (reviewerOwnerMarkerRef) reads.push(tx.get(reviewerOwnerMarkerRef));
        const snapshots = await Promise.all(reads);
        const fresh = snapshots[0];
        const accessSnapshot = reviewerAccessRef ? snapshots[1] : null;
        const roleSnapshot = reviewerRoleRef ? snapshots[2] : null;
        const ownerMarkerSnapshot = reviewerOwnerMarkerRef ? snapshots[1] : null;
        if (!fresh.exists
          || fresh.data().uid !== initialApp.uid
          || normalizeAgentType(fresh.data().agentType) !== agentType
          || fresh.data().accountClaimStatus === 'pending'
          || !['manual_verification_pending', 'additional_information_requested'].includes(fresh.data().status)) {
          throw Object.assign(new Error('Only unchanged applications awaiting manual review can be rejected.'), { status: 409 });
        }
        assertReviewerCurrent(admin, fresh.data(), accessSnapshot, roleSnapshot, ownerMarkerSnapshot);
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
      subject = 'Bharat Financial Services — ' + typeLabel + ' application decision';
      emailText = `Your Bharat Financial Services ${typeLabel} application was not approved. Reason: ${reason}`;
    } else {
      // Staff reviewers still require at least one supporting document.
      // System Owner (admin) may approve directly without uploaded documents when desired.
      const documents = await appRef.collection('documents').limit(1).get();
      const hasDocuments = !documents.empty;
      if (!hasDocuments && !isAdmin) {
        return badRequest('At least one supporting document must be uploaded before approval. Use Request info to ask the applicant for documents.', 409);
      }
      const approvedWithoutDocuments = isAdmin && !hasDocuments;
      const allowedApproveStatuses = isAdmin
        ? ['manual_verification_pending', 'additional_information_requested']
        : ['manual_verification_pending'];

      const applicantAuth = await adminAuth.getUser(initialApp.uid);
      // Keep the established Agent ID format; programme type is stored separately.
      approvedAgentId = `BFS-AGT-${Date.now().toString(36).toUpperCase()}-${randomBytes(2).toString('hex').toUpperCase()}`;
      const agentProfileRef = db.collection('agentProfiles').doc(initialApp.uid);
      const userProfileRef = db.collection('users').doc(initialApp.uid);

      await db.runTransaction(async tx => {
        const reads = [tx.get(appRef)];
        if (reviewerAccessRef) reads.push(tx.get(reviewerAccessRef), tx.get(reviewerRoleRef));
        if (reviewerOwnerMarkerRef) reads.push(tx.get(reviewerOwnerMarkerRef));
        const snapshots = await Promise.all(reads);
        const freshApp = snapshots[0];
        const accessSnapshot = reviewerAccessRef ? snapshots[1] : null;
        const roleSnapshot = reviewerRoleRef ? snapshots[2] : null;
        const ownerMarkerSnapshot = reviewerOwnerMarkerRef ? snapshots[1] : null;
        if (
          !freshApp.exists ||
          !allowedApproveStatuses.includes(freshApp.data().status) ||
          freshApp.data().uid !== initialApp.uid ||
          normalizeAgentType(freshApp.data().agentType) !== agentType
        ) {
          throw Object.assign(new Error('The application, candidate account or agent programme changed. Refresh before approving.'), { status: 409 });
        }

        assertReviewerCurrent(admin, freshApp.data(), accessSnapshot, roleSnapshot, ownerMarkerSnapshot);

        if (paymentRequired) {
          const paymentRecordRef = paymentRef || externalPaymentRef;
          const freshPayment = await tx.get(paymentRecordRef);
          if (paymentRef) {
            const freshOrder = freshPayment.exists ? freshPayment.data() : {};
            const expectedFee = Number(freshApp.data().registrationFee ?? 0);
            if (
              !freshPayment.exists ||
              freshOrder.status !== 'PAID_VERIFIED' ||
              freshOrder.targetType !== 'application' ||
              freshOrder.targetId !== applicationId ||
              Number(freshOrder.amountPaid || 0) + 0.01 < expectedFee
            ) {
              throw Object.assign(new Error('The verified Direct UPI payment order has changed or is no longer fully paid. Refresh before approving.'), { status: 409 });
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
              throw Object.assign(new Error('The Direct UPI payment link is no longer fully verified. Verify payment again before approving.'), { status: 409 });
            }
          }
        } else if (freshApp.data().paymentRequired !== false && Number(freshApp.data().registrationFee ?? 499) > 0) {
          throw Object.assign(new Error('The application fee setting changed. Refresh and verify payment before approving.'), { status: 409 });
        }

        tx.update(appRef, {
          status: 'approved', agentId: approvedAgentId, reviewedByUid: admin.uid,
          reviewedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
          automaticVerification: {
            ...(freshApp.data().automaticVerification || {}),
            documentsUploaded: hasDocuments,
            ...(approvedWithoutDocuments ? { adminApprovedWithoutDocuments: true } : {}),
          },
        });
        tx.create(historyRef, {
          action, agentId: approvedAgentId, reviewedByUid: admin.uid,
          reviewedByEmail: admin.email,
          ...(approvedWithoutDocuments
            ? {
                documentsOverrideByAdmin: true,
                message: safeString(body.message || 'Approved directly by System Owner without requiring uploaded documents.', 500),
              }
            : {}),
          createdAt: FieldValue.serverTimestamp(),
        });
        tx.set(agentProfileRef, {
          uid: initialApp.uid, agentId: approvedAgentId, applicationId,
          agentType, agentTypeLabel: typeLabel,
          displayName: initialApp.fullName, email: initialApp.email, mobile: initialApp.mobile,
          address: initialApp.address || '',
          state: initialApp.state || '',
          district: initialApp.district || '',
          city: initialApp.city || '',
          pinCode: initialApp.pinCode || '',
          fatherName: agentType === 'csc' ? (initialApp.fatherName || '') : '',
          shopName: agentType === 'csc' ? (initialApp.shopName || '') : '',
          businessAddress: agentType === 'csc' ? (initialApp.businessAddress || '') : '',
          cscId: agentType === 'csc' ? (initialApp.cscId || '') : '',
          bankName: agentType === 'sales' ? (initialApp.bankName || '') : '',
          preferredTerritory: agentType === 'sales' ? (initialApp.preferredTerritory || '') : '',
          salesExperience: agentType === 'sales' ? (initialApp.salesExperience || '') : '',
          status: 'active', createdAt: FieldValue.serverTimestamp(),
        });
        tx.set(userProfileRef, {
          role: 'agent', agentType, agentTypeLabel: typeLabel, agentId: approvedAgentId,
          displayName: initialApp.fullName, email: initialApp.email,
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
      });

      // Custom claims are assigned only after the paid application is committed as approved.
      try {
        await adminAuth.setCustomUserClaims(initialApp.uid, {
          ...(applicantAuth.customClaims || {}), role: 'agent', agentType, agentTypeLabel: typeLabel, agentId: approvedAgentId,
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
        recipientUid: initialApp.uid, title: typeLabel + ' application approved',
        message: `Congratulations! Your ${typeLabel} application is approved. Your Agent ID is ${approvedAgentId}. Sign out and sign in again to refresh your agent access.`,
        applicationId, createdAt: FieldValue.serverTimestamp(), read: false,
      };
      try {
        await db.collection('notifications').add(notification);
      } catch (notificationError) {
        console.error('Application approved but applicant notification could not be saved', notificationError);
      }
      subject = 'Bharat Financial Services — ' + typeLabel + ' application approved';
      emailText = `Congratulations ${initialApp.fullName}! Your Bharat Financial Services ${typeLabel} application has been approved. Your Agent ID is ${approvedAgentId}. Please sign out and sign in again to access your agent dashboard.`;
    }

    try {
      await audit(admin, `agent-application.${action}`, 'agentApplication', applicationId);
    } catch (auditError) {
      console.error('Application review committed but audit log write failed', auditError);
    }
    if (initialApp.email) {
      try {
        await sendEmail({ to: initialApp.email, name: initialApp.fullName, subject, text: emailText });
      } catch (emailError) {
        console.error('Application review was saved but applicant email could not be sent', emailError);
      }
    }
    return json(200, { ok: true, action, ...(approvedAgentId ? { agentId: approvedAgentId } : {}) });
  } catch (error) {
    console.error('review-agent-application', error);
    return json(errorStatus(error), { error: error.message || 'Could not process application review.' });
  }
};
