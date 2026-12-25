import { createHash, randomUUID } from 'node:crypto';
import { db, FieldValue } from './shared/admin.mjs';
import { requireUser, getLeadForUser, errorStatus } from './shared/auth.mjs';
import { assertCurrentStaffLeadMutation } from './shared/access-control.mjs';
import { isAgentSuspended } from './shared/agent-access.mjs';
import { withEffectiveStaffPermissions } from './shared/staff-role-permissions.mjs';
import { normalizeAgentType, agentTypeLabel } from './shared/agent-types.mjs';
import { normalizeLoanTeleverificationForm, assertLoanTeleverificationComplete, LOAN_FORM_SCHEMA_VERSION } from './shared/loan-televerification.mjs';
import { rateLimit } from './shared/rate-limit.mjs';
import { json, methodNotAllowed } from './shared/http.mjs';

const SUBMISSION_ID_PATTERN = /^[A-Za-z0-9_-]{16,80}$/;
const MAX_BODY_BYTES = 48 * 1024;

function fail(message, status = 400, code = '') {
  throw Object.assign(new Error(message), { status, ...(code ? { code } : {}) });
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

function changedSections(previous = {}, next = {}) {
  const keys = new Set([...Object.keys(previous || {}), ...Object.keys(next || {})]);
  return [...keys].filter(key =>
    JSON.stringify(previous?.[key] ?? null) !== JSON.stringify(next?.[key] ?? null)
  ).slice(0, 20);
}

function sourceSnapshotFor({ lead, ownerProfile, agentProfile, leadId }) {
  const submitterRole = String(lead.submittedByRole || ownerProfile?.role || 'admin');
  const agentType = normalizeAgentType(lead.agentType);
  const submitterName = String(
    agentProfile?.displayName || ownerProfile?.displayName || lead.submittedBy || 'BFS team member'
  ).slice(0, 100);
  const storedAgentCode = agentProfile?.agentId || ownerProfile?.agentId;
  const agentCode = submitterRole === 'agent' && typeof storedAgentCode === 'string'
    ? storedAgentCode.slice(0, 80)
    : null;
  const createdDate = lead.createdAt?.toDate?.()
    || (lead.createdAt instanceof Date ? lead.createdAt : null);
  const loginDate = createdDate
    ? new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
      }).format(createdDate)
    : '';
  const subSourceType = submitterRole === 'agent'
    ? agentTypeLabel(agentType)
    : submitterRole === 'staff' ? 'BFS Staff' : 'Direct / BFS Administrator';
  return {
    sourceType: 'Bharat Financial Services',
    programme: agentTypeLabel(agentType),
    subSourceType,
    submitterName,
    submitterRole,
    agentCode,
    leadReference: leadId,
    loginDate,
    formReference: 'TV-' + leadId,
  };
}


function fieldProvenanceFor(lead, form, source) {
  const provenance = {};
  const assign = (path, origin) => { provenance[path] = origin; };
  const markPrefill = (path, leadValue, formValue) => {
    if (leadValue === undefined || leadValue === null || leadValue === '') return;
    assign(path, String(leadValue).trim() === String(formValue ?? '').trim()
      ? 'lead_prefilled'
      : 'verifier_corrected');
  };
  markPrefill('applicant.name', lead.name, form.applicant?.name);
  markPrefill('contact.primaryMobile', lead.mobile, form.contact?.primaryMobile);
  markPrefill('contact.alternateMobile', lead.alt, form.contact?.alternateMobile);
  markPrefill('address.city', lead.city, form.address?.city);
  markPrefill('address.state', lead.state, form.address?.state);
  markPrefill('employment.type', lead.employment, form.employment?.type);
  markPrefill('employment.netMonthlyIncome', Number(lead.income) > 0 ? Number(lead.income) : '', form.employment?.netMonthlyIncome);
  markPrefill('loan.product', lead.loan, form.loan?.product);
  markPrefill('loan.requestedAmount', Number(lead.amount) > 0 ? Number(lead.amount) : '', form.loan?.requestedAmount);
  for (const section of ['applicant','contact','address','employment','loan','bank','kyc','references','nominee','manager','documentsProvided','call']) {
    const value = form[section];
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      for (const key of Object.keys(value)) {
        const path = section + '.' + key;
        if (!provenance[path]) assign(path, 'verifier_entered_or_confirmed');
      }
    }
  }
  for (const key of Object.keys(form.postSanction || {})) {
    assign('postSanction.' + key, 'lender_reported');
  }
  for (const key of Object.keys(source || {})) {
    assign('sourceSnapshot.' + key, 'server_derived');
  }
  return provenance;
}

function hasSensitiveOutcomeInput(value) {
  return value && typeof value === 'object' && Object.values(value)
    .some(item => item !== '' && item !== null && item !== undefined);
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
    const formStatus = body.formStatus === 'completed' ? 'completed'
      : body.formStatus === 'draft' ? 'draft' : '';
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
    const requestHash = createHash('sha256').update(JSON.stringify({
      form: body.form, formStatus, expectedRevision,
    })).digest('hex');

    const result = await db.runTransaction(async tx => {
      const [leadSnap, currentSnap, requestSnap, staffAccessSnap, staffRoleSnap,
        ownerMarkerSnap, ownerProfileSnap, ownerAgentSnap, actorProfileSnap] = await Promise.all([
        tx.get(leadRef),
        tx.get(currentRef),
        tx.get(requestRef),
        user.role === 'staff' ? tx.get(db.collection('staffAccess').doc(user.uid)) : Promise.resolve(null),
        user.role === 'staff' ? tx.get(db.collection('staffRoles').doc(user.staffRoleId)) : Promise.resolve(null),
        user.role === 'admin' ? tx.get(db.collection('settings').doc('adminBootstrap')) : Promise.resolve(null),
        user.role === 'agent' ? tx.get(db.collection('users').doc(user.uid)) : Promise.resolve(null),
        user.role === 'agent' ? tx.get(db.collection('agentProfiles').doc(user.uid)) : Promise.resolve(null),
        tx.get(db.collection('users').doc(user.uid)),
      ]);

      if (!leadSnap.exists) fail('Lead not found.', 404);
      const lead = leadSnap.data();
      const existing = currentSnap.exists ? currentSnap.data() : null;
      const currentRevision = Number(existing?.revision || 0);
      const isCreate = !existing;
      const requiredPermission = isCreate ? 'televerification.create' : 'televerification.update';

      if (user.role === 'admin') {
        if (ownerMarkerSnap?.data()?.uid !== user.uid) {
          fail('System Owner access changed. Sign in again.', 403);
        }
      } else if (user.role === 'staff') {
        if (!staffAccessSnap?.exists || !staffRoleSnap?.exists) {
          fail('Your staff access changed. Sign in again.', 403);
        }
        const liveRole = withEffectiveStaffPermissions({
          id: staffRoleSnap.id, ...staffRoleSnap.data(),
        });
        assertCurrentStaffLeadMutation(
          user, staffAccessSnap.data(), liveRole, lead, requiredPermission
        );
        if (hasSensitiveOutcomeInput(body.form.postSanction) &&
            liveRole.permissions?.['televerification.outcome_update'] !== true) {
          fail('Your role cannot update sanction and disbursement details.', 403);
        }
      } else if (user.role === 'agent') {
        if (lead.ownerUid !== user.uid) fail('Agents can only update forms for their own leads.', 403);
        const agentProfile = ownerAgentSnap?.exists ? ownerAgentSnap.data() : {};
        const userProfile = ownerProfileSnap?.exists ? ownerProfileSnap.data() : {};
        if (isAgentSuspended({ userProfile, agentProfile })) fail('This agent account is suspended.', 403);
      } else {
        fail('You do not have permission to save this form.', 403);
      }

      if (requestSnap.exists) {
        const prior = requestSnap.data();
        if (prior.uid !== user.uid || prior.requestHash !== requestHash) {
          fail('This submission ID was already used for different form data. Refresh and submit again.', 409);
        }
        return { replay: true, revision: prior.revision, formStatus: prior.formStatus };
      }

      if (currentRevision !== expectedRevision) {
        fail('This form was changed by another user. Reload the form before saving your changes.', 409, 'REVISION_CONFLICT');
      }

      const outcomeAllowed = user.role === 'admin' ||
        (user.role === 'staff' && withEffectiveStaffPermissions({
          id: staffRoleSnap.id, ...staffRoleSnap.data(),
        }).permissions?.['televerification.outcome_update'] === true);
      const normalized = normalizeLoanTeleverificationForm(body.form, {
        leadLoan: String(lead.loan || ''),
        allowOutcome: outcomeAllowed,
      });
      if (!outcomeAllowed && existing?.form?.postSanction) {
        normalized.postSanction = existing.form.postSanction;
      }
      if (formStatus === 'completed') assertLoanTeleverificationComplete(normalized);

      const actorProfile = actorProfileSnap?.exists ? actorProfileSnap.data() : {};
      let ownerProfile = user.role === 'agent'
        ? (ownerProfileSnap?.exists ? ownerProfileSnap.data() : {})
        : {};
      let ownerAgent = user.role === 'agent'
        ? (ownerAgentSnap?.exists ? ownerAgentSnap.data() : {})
        : {};
      if (user.role !== 'agent' && lead.ownerUid) {
        const [leadOwnerProfile, leadOwnerAgent] = await Promise.all([
          tx.get(db.collection('users').doc(lead.ownerUid)),
          tx.get(db.collection('agentProfiles').doc(lead.ownerUid)),
        ]);
        ownerProfile = leadOwnerProfile.exists ? leadOwnerProfile.data() : {};
        ownerAgent = leadOwnerAgent.exists ? leadOwnerAgent.data() : {};
      }

      const source = existing?.sourceSnapshot || sourceSnapshotFor({ lead, ownerProfile, agentProfile: ownerAgent, leadId });
      const fieldProvenance = fieldProvenanceFor(lead, normalized, source);
      const nextRevision = currentRevision + 1;
      const revisionRef = revisionsRef.doc('revision_' + String(nextRevision).padStart(6, '0'));
      const actorName = String(actorProfile.displayName || user.claims?.name || user.email || 'BFS user').slice(0, 100);
      const createdAt = FieldValue.serverTimestamp();
      const changedFields = changedSections(existing?.form || {}, normalized);
      const record = {
        recordType: 'current',
        leadId,
        schemaVersion: LOAN_FORM_SCHEMA_VERSION,
        revision: nextRevision,
        formStatus,
        form: normalized,
        fieldProvenance,
        sourceSnapshot: source,
        verifier: { uid: user.uid, name: actorName, email: user.email || '', role: user.role },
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
        fieldProvenance,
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
        uid: user.uid, leadId, requestHash,
        revision: nextRevision, formStatus, createdAt,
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
    return json(errorStatus(error), {
      error: error.message || 'Could not save the loan tele-verification form.',
      ...(typeof error.code === 'string' ? { code: error.code } : {}),
    });
  }
};
