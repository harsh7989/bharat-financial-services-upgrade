import { createHash, randomUUID } from 'node:crypto';
import { db, FieldValue } from './shared/admin.mjs';
import { requireUser, getLeadForUser, errorStatus } from './shared/auth.mjs';
import {
  assertCurrentStaffLeadMutation,
} from './shared/access-control.mjs';
import { isAgentSuspended } from './shared/agent-access.mjs';
import { normalizeLoanTeleverificationForm, LOAN_FORM_SCHEMA_VERSION } from './shared/loan-televerification.mjs';
import { rateLimit } from './shared/rate-limit.mjs';
import { json, methodNotAllowed } from './shared/http.mjs';

const SUBMISSION_ID_PATTERN = /^[A-Za-z0-9_-]{16,80}$/;
const MAX_BODY_BYTES = 48 * 1024;

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

async function readBody(request) {
  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > MAX_BODY_BYTES) fail('Form submission is too large.', 413);
  const raw = await request.text();
  if (Buffer.byteLength(raw, 'utf8') > MAX_BODY_BYTES) fail('Form submission is too large.', 413);
  let body;
  try { body = JSON.parse(raw); } catch { fail('Invalid form submission.'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail('Invalid form submission.');
  return body;
}

function can(user, permission) {
  return user?.role === 'admin' || user?.role === 'agent' ||
    user?.staffRole?.permissions?.[permission] === true;
}

function formChangedSections(previous = {}, next = {}) {
  const keys = new Set([...Object.keys(previous || {}), ...Object.keys(next || {})]);
  return [...keys].filter(key => JSON.stringify(previous?.[key] ?? null) !== JSON.stringify(next?.[key] ?? null))
    .filter(key => key !== 'postSanction' || true)
    .slice(0, 20);
}

function sourceSnapshotFor({ lead, ownerProfile, agentProfile, leadId }) {
  const submitterRole = String(lead.submittedByRole || ownerProfile?.role || 'admin');
  const agentType = lead.agentType === 'sales' ? 'sales' : 'csc';
  const submitterName = String(
    agentProfile?.displayName || ownerProfile?.displayName || lead.submittedBy || 'BFS team member'
  ).slice(0, 100);
  const agentCode = submitterRole === 'agent' && typeof agentProfile?.agentId === 'string'
    ? agentProfile.agentId.slice(0, 80)
    : null;
  const dateValue = lead.createdAt?.toDate?.() || (lead.createdAt instanceof Date ? lead.createdAt : null);
  const loginDate = dateValue
    ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(dateValue)
    : '';
  const subSourceType = submitterRole === 'agent'
    ? (agentType === 'sales' ? 'Banking Sales Representative' : 'Digital Seva Partner (CSC VLE)')
    : submitterRole === 'staff' ? 'BFS Staff' : 'Direct / BFS Administrator';
  return {
    sourceType: 'Bharat Financial Services',
    subSourceType,
    submitterName,
    submitterRole,
    agentCode,
    leadReference: leadId,
    loginDate,
    formReference: 'TV-' + leadId,
  };
}

function assertCompletedForm(form) {
  if (!form.applicant.name || !form.contact.primaryMobile || !form.loan.product ||
      !form.loan.requestedAmount || !form.call.outcome) {
    fail('To mark this form complete, enter the applicant name, primary mobile, loan product, requested amount and call outcome.', 409);
  }
}

export default async request => {
  if (request.method !== 'POST') return methodNotAllowed('POST');

  try {
    const user = await requireUser(request, ['admin', 'agent', 'staff']);
    await rateLimit(user, 'save-loan-televerification', 30, 60 * 60 * 1000);
    const body = await readBody(request);

    const leadId = typeof body.leadId === 'string' ? body.leadId.trim() : '';
    const submissionId = typeof body.submissionId === 'string' ? body.submissionId.trim() : '';
    const expectedRevision = Number(body.expectedRevision);
    const formStatus = body.formStatus === 'completed' ? 'completed' : body.formStatus === 'draft' ? 'draft' : '';
    if (!leadId || !SUBMISSION_ID_PATTERN.test(submissionId) ||
        !Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || !formStatus ||
        !body.form || typeof body.form !== 'object' || Array.isArray(body.form)) {
      fail('Lead, valid form revision, submission ID and form status are required.');
    }

    const { ref: leadRef } = await getLeadForUser(user, leadId, 'televerification.read');
    const currentRef = leadRef.collection('loanTeleverification').doc('current');
    const revisionsRef = leadRef.collection('loanTeleverification');
    const auditRef = db.collection('auditLogs').doc(randomUUID());
    const requestRef = db.collection('loanTeleverificationSubmissions').doc(
      createHash('sha256').update(user.uid + ':' + leadId + ':' + submissionId).digest('hex')
    );

    const canOutcome = can(user, 'televerification.outcome_update');
    const normalized = normalizeLoanTeleverificationForm(body.form, {
      leadLoan: String((await leadRef.get()).data()?.loan || ''),
      allowOutcome: canOutcome,
    });
    if (formStatus === 'completed') assertCompletedForm(normalized);

    const requestHash = createHash('sha256').update(JSON.stringify({
      form: normalized, formStatus, expectedRevision,
    })).digest('hex');

    const result = await db.runTransaction(async tx => {
      const [leadSnap, currentSnap, requestSnap] = await Promise.all([
        tx.get(leadRef), tx.get(currentRef), tx.get(requestRef),
      ]);
      const lead = leadSnap.exists ? leadSnap.data() : null;
      if (!lead) fail('Lead not found.', 404);

      const existing = currentSnap.exists ? currentSnap.data() : null;
      const currentRevision = Number(existing?.revision || 0);

      if (requestSnap.exists) {
        const prior = requestSnap.data();
        if (prior.uid !== user.uid || prior.requestHash !== requestHash) {
          fail('This submission ID was already used for different form data. Refresh and submit again.', 409);
        }
        return { replay: true, revision: prior.revision, formStatus: prior.formStatus };
      }

      if (currentRevision !== expectedRevision) {
        fail('This form was changed by another user. Reload the form before saving your changes.', 409);
      }

      const isCreate = !existing;
      const requiredPermission = isCreate ? 'televerification.create' : 'televerification.update';
      if (!can(user, requiredPermission)) fail('Your role cannot ' + (isCreate ? 'create' : 'update') + ' this tele-verification form.', 403);

      const [staffAccessSnap, staffRoleSnap, ownerMarkerSnap, ownerProfileSnap, ownerAgentSnap, actorProfileSnap] = await Promise.all([
        user.role === 'staff' ? tx.get(db.collection('staffAccess').doc(user.uid)) : Promise.resolve(null),
        user.role === 'staff' ? tx.get(db.collection('staffRoles').doc(user.staffRoleId)) : Promise.resolve(null),
        user.role === 'admin' ? tx.get(db.collection('settings').doc('adminBootstrap')) : Promise.resolve(null),
        lead.ownerUid ? tx.get(db.collection('users').doc(lead.ownerUid)) : Promise.resolve(null),
        lead.ownerUid ? tx.get(db.collection('agentProfiles').doc(lead.ownerUid)) : Promise.resolve(null),
        tx.get(db.collection('users').doc(user.uid)),
      ]);

      if (user.role === 'admin' && ownerMarkerSnap?.data()?.uid !== user.uid) {
        fail('System Owner access changed. Sign in again.', 403);
      }
      if (user.role === 'staff') {
        if (!staffAccessSnap?.exists || !staffRoleSnap?.exists) {
          fail('Your staff access changed. Sign in again.', 403);
        }
        assertCurrentStaffLeadMutation(
          user,
          staffAccessSnap.data(),
          { id: staffRoleSnap.id, ...staffRoleSnap.data() },
          lead,
          requiredPermission,
        );
        if (canOutcome && Object.keys(normalized.postSanction || {}).length === 0 &&
            Object.values(body.form.postSanction || {}).some(value => value !== '' && value !== null && value !== undefined)) {
          fail('Your role cannot update sanction and disbursement details.', 403);
        }
      } else if (user.role === 'agent') {
        if (lead.ownerUid !== user.uid) fail('Agents can only update forms for their own leads.', 403);
        const ownerProfile = ownerProfileSnap?.exists ? ownerProfileSnap.data() : {};
        const ownerAgent = ownerAgentSnap?.exists ? ownerAgentSnap.data() : {};
        if (isAgentSuspended({ userProfile: ownerProfile, agentProfile: ownerAgent })) {
          fail('This agent account is suspended.', 403);
        }
      }

      const actorProfile = actorProfileSnap?.exists ? actorProfileSnap.data() : {};
      const ownerProfile = ownerProfileSnap?.exists ? ownerProfileSnap.data() : {};
      const ownerAgent = ownerAgentSnap?.exists ? ownerAgentSnap.data() : {};
      const source = sourceSnapshotFor({ lead, ownerProfile, agentProfile: ownerAgent, leadId });
      const nextRevision = currentRevision + 1;
      const revisionId = 'revision_' + String(nextRevision).padStart(6, '0');
      const revisionRef = revisionsRef.doc(revisionId);
      const actorName = String(actorProfile.displayName || user.claims?.name || user.email || 'BFS user').slice(0, 100);
      const createdAt = FieldValue.serverTimestamp();
      const priorForm = existing?.form || {};
      const changedFields = formChangedSections(priorForm, normalized);

      const record = {
        recordType: 'current',
        leadId,
        schemaVersion: LOAN_FORM_SCHEMA_VERSION,
        revision: nextRevision,
        formStatus,
        form: normalized,
        sourceSnapshot: source,
        verifier: {
          uid: user.uid,
          name: actorName,
          email: user.email || '',
          role: user.role,
        },
        createdAt: existing?.createdAt || createdAt,
        updatedAt: createdAt,
        updatedByUid: user.uid,
      };
      const revisionRecord = {
        recordType: 'revision',
        leadId,
        schemaVersion: LOAN_FORM_SCHEMA_VERSION,
        revision: nextRevision,
        formStatus,
        form: normalized,
        sourceSnapshot: source,
        actorUid: user.uid,
        actorName,
        actorEmail: user.email || '',
        actorRole: user.role,
        changedFields,
        createdAt,
      };

      if (existing) tx.set(currentRef, record);
      else tx.create(currentRef, record);
      tx.create(revisionRef, revisionRecord);
      tx.create(requestRef, {
        uid: user.uid,
        leadId,
        requestHash,
        revision: nextRevision,
        formStatus,
        createdAt,
      });
      tx.create(auditRef, {
        actorUid: user.uid,
        actorEmail: user.email || '',
        actorRole: user.role,
        action: isCreate ? 'loan-televerification.created' : 'loan-televerification.updated',
        targetType: 'lead',
        targetId: leadId,
        metadata: { revision: nextRevision, formStatus, changedFields },
        createdAt,
      });

      return { replay: false, revision: nextRevision, formStatus };
    });

    return json(result.replay ? 200 : 201, {
      ok: true,
      ...result,
      message: result.replay ? 'This form submission was already saved.' : 'Loan tele-verification form saved.',
    });
  } catch (error) {
    console.error('save-loan-televerification', error);
    return json(errorStatus(error), { error: error.message || 'Could not save the loan tele-verification form.' });
  }
};
