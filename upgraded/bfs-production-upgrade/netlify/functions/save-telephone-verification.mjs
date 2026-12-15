import { createHash, randomUUID } from 'node:crypto';
import { db, FieldValue } from './shared/admin.mjs';
import { requireUser, getLeadForUser, errorStatus } from './shared/auth.mjs';
import { assertCurrentStaffLeadMutation } from './shared/access-control.mjs';
import { staffAuthTimeIsFresh } from './shared/staff-session.mjs';
import { withEffectiveStaffPermissions } from './shared/staff-role-permissions.mjs';
import { rateLimit } from './shared/rate-limit.mjs';
import { json, parseJson, safeString, badRequest, methodNotAllowed } from './shared/http.mjs';
import {
  hashVerificationRequest,
  verificationIdempotencyDocumentId,
  validateVerificationSubmissionId,
} from './shared/verification-idempotency.mjs';

const VERIFICATION_STATUSES = new Set([
  'Verified',
  'Partially Verified',
  'Rejected',
  'Pending',
  'Call Back Required',
]);

function statusError(message, status = 409) {
  return Object.assign(new Error(message), { status });
}

function normaliseAnswers(value) {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100) {
    throw Object.assign(new Error('Provide valid answers for the active telephone questionnaire.'), { status: 400 });
  }
  return value.map(item => ({
    questionId: safeString(item?.questionId, 128),
    answer: safeString(item?.answer, 250),
    remarks: safeString(item?.remarks, 500),
  }));
}

function assertActiveQuestionAnswers(questionSnapshot, submittedAnswers) {
  const allowed = new Map(questionSnapshot.docs.map(doc => {
    const data = doc.data();
    return [doc.id, {
      label: safeString(data.label || doc.id, 200),
      options: new Set((Array.isArray(data.options) ? data.options : [])
        .map(option => typeof option === 'string' ? option : safeString(option?.value, 250))
        .filter(Boolean)),
      order: Number.isFinite(Number(data.order)) ? Number(data.order) : 100,
    }];
  }));
  if (allowed.size === 0) throw statusError('No active telephone verification questions are configured.', 409);

  const seen = new Set();
  const answers = [];
  for (const item of submittedAnswers) {
    const question = allowed.get(item.questionId);
    if (!question || seen.has(item.questionId) || !question.options.has(item.answer)) {
      throw Object.assign(
        new Error('One or more answers are missing, duplicated or invalid for the active questionnaire.'),
        { status: 400 },
      );
    }
    seen.add(item.questionId);
    answers.push({
      questionId: item.questionId,
      questionLabel: question.label,
      questionOrder: question.order,
      answer: item.answer,
      remarks: item.remarks,
    });
  }
  if (seen.size !== allowed.size) {
    throw Object.assign(new Error('Please answer every active verification question exactly once.'), { status: 400 });
  }
  return answers.sort((a, b) => a.questionOrder - b.questionOrder || a.questionId.localeCompare(b.questionId));
}

export default async request => {
  if (request.method !== 'POST') return methodNotAllowed('POST');

  try {
    const user = await requireUser(request, ['admin', 'staff']);
    await rateLimit(user, 'telephone-verification', 20, 60 * 60 * 1000);

    const body = await parseJson(request);
    const leadId = safeString(body?.leadId, 60);
    if (!leadId || !Array.isArray(body?.answers)) {
      return badRequest('Lead ID and verification answers are required.');
    }

    let submissionId;
    try {
      submissionId = validateVerificationSubmissionId(body.submissionId);
    } catch (error) {
      return badRequest(error.message, error.status || 400);
    }

    const submittedAnswers = normaliseAnswers(body.answers);
    const status = VERIFICATION_STATUSES.has(body.status) ? body.status : 'Pending';
    const remarks = safeString(body.remarks, 1500);
    const requestHash = hashVerificationRequest({ leadId, status, remarks, answers: submittedAnswers });

    const { ref: leadRef } = await getLeadForUser(user, leadId, 'verification.create');
    const verificationRef = leadRef.collection('verifications').doc();
    const idempotencyRef = db.collection('verificationSubmissionRequests').doc(
      verificationIdempotencyDocumentId(user.uid, leadId, submissionId),
    );
    const auditRef = db.collection('auditLogs').doc(randomUUID());
    const questionsQuery = db.collection('verificationQuestions').where('active', '==', true);
    const staffAccessRef = user.role === 'staff' ? db.collection('staffAccess').doc(user.uid) : null;
    const staffRoleRef = user.role === 'staff' ? db.collection('staffRoles').doc(user.staffRoleId) : null;
    const ownerMarkerRef = user.role === 'admin' ? db.collection('settings').doc('adminBootstrap') : null;

    const result = await db.runTransaction(async transaction => {
      const reads = [
        transaction.get(leadRef),
        transaction.get(questionsQuery),
        transaction.get(idempotencyRef),
      ];
      if (staffAccessRef) reads.push(transaction.get(staffAccessRef), transaction.get(staffRoleRef));
      if (ownerMarkerRef) reads.push(transaction.get(ownerMarkerRef));

      const snapshots = await Promise.all(reads);
      let index = 0;
      const leadSnapshot = snapshots[index++];
      const questionsSnapshot = snapshots[index++];
      const idempotencySnapshot = snapshots[index++];
      const staffAccessSnapshot = staffAccessRef ? snapshots[index++] : null;
      const staffRoleSnapshot = staffRoleRef ? snapshots[index++] : null;
      const ownerMarkerSnapshot = ownerMarkerRef ? snapshots[index++] : null;

      if (!leadSnapshot.exists) throw statusError('Lead not found.', 404);
      const currentLead = { ...leadSnapshot.data(), id: leadId };

      if (user.role === 'staff') {
        if (!staffAccessSnapshot?.exists || !staffRoleSnapshot?.exists) {
          throw statusError('Your staff access has changed. Sign in again.', 403);
        }
        assertCurrentStaffLeadMutation(
          user,
          staffAccessSnapshot.data(),
          { id: staffRoleSnapshot.id, ...staffRoleSnapshot.data() },
          currentLead,
          'verification.create',
        );
      } else if (ownerMarkerSnapshot?.data()?.uid !== user.uid) {
        throw statusError('System Owner access changed. Sign in again.', 403);
      }

      if (idempotencySnapshot.exists) {
        const existing = idempotencySnapshot.data();
        if (existing.uid !== user.uid || existing.requestHash !== requestHash) {
          throw statusError('This verification submission key was already used for different answers. Review the form and submit again.');
        }
        const existingVerificationRef = leadRef.collection('verifications').doc(existing.verificationId);
        const existingVerificationSnapshot = await transaction.get(existingVerificationRef);
        if (!existingVerificationSnapshot.exists) {
          throw statusError('The original verification record could not be found. Contact the System Owner before retrying.');
        }
        return { created: false, verificationId: existing.verificationId };
      }

      const answers = assertActiveQuestionAnswers(questionsSnapshot, submittedAnswers);
      const record = {
        leadId,
        callerUid: user.uid,
        callerEmail: user.email || '',
        answers,
        status,
        remarks,
        createdAt: FieldValue.serverTimestamp(),
      };

      transaction.create(verificationRef, record);
      transaction.create(auditRef, {
        actorUid: user.uid,
        actorEmail: user.email || '',
        actorRole: user.role,
        action: 'telephone-verification.created',
        targetType: 'lead',
        targetId: leadId,
        metadata: { verificationId: verificationRef.id, status },
        createdAt: FieldValue.serverTimestamp(),
      });
      transaction.create(idempotencyRef, {
        uid: user.uid,
        leadId,
        requestHash,
        verificationId: verificationRef.id,
        createdAt: FieldValue.serverTimestamp(),
      });
      return { created: true, verificationId: verificationRef.id };
    });

    return json(result.created ? 201 : 200, {
      ok: true,
      verificationId: result.verificationId,
      idempotentReplay: !result.created,
    });
  } catch (error) {
    console.error('save-telephone-verification', error);
    return json(errorStatus(error), { error: error.message || 'Could not save verification.' });
  }
};
