import { db, FieldValue } from './shared/admin.mjs';
import { requireUser, getLeadForUser, errorStatus } from './shared/auth.mjs';
import { assertAdminRole, assertCurrentStaffLeadMutation } from './shared/access-control.mjs';
import { json, parseJson, safeString, badRequest, methodNotAllowed } from './shared/http.mjs';
import { audit } from './shared/audit.mjs';

const STATUSES = new Set(['New', 'Contacted', 'Processing', 'Approved', 'Rejected']);

export default async (request) => {
  if (request.method !== 'PATCH') return methodNotAllowed('PATCH');

  try {
    const user = await requireUser(request, ['admin', 'staff']);
    const body = await parseJson(request);
    if (!body) return badRequest('Invalid request body.');
    if (body.status === undefined && body.internal === undefined) return badRequest('No supported fields were supplied.');

    if (body.internal !== undefined) assertAdminRole(user);

    const staffPermissions = user.role === 'staff' ? (user.staffRole?.permissions || {}) : null;
    const requiredLeadPermission = body.internal !== undefined && body.status === undefined
      ? 'leads.internal_notes'
      : user.role === 'staff' && staffPermissions['leads.update_all'] === true
        ? 'leads.update_all'
        : 'leads.update_assigned';
    const { ref, lead } = await getLeadForUser(user, body.leadId, requiredLeadPermission);

    const leadPatch = {
      // Remove any legacy copy from the agent-readable lead document.
      internal: FieldValue.delete(),
      updatedAt: FieldValue.serverTimestamp(),
    };
    const auditFields = [];
    let internalValue;

    if (body.status !== undefined) {
      if (!STATUSES.has(body.status)) return badRequest('Invalid lead status.');
      leadPatch.status = body.status;
      auditFields.push('status');
    }

    if (body.internal !== undefined) {
      internalValue = safeString(body.internal, 3000);
      auditFields.push('internal');
    }

    if (!auditFields.length) return badRequest('No supported fields were supplied.');

    const notesRef = ref.collection('adminNotes').doc('current');

    const staffAccessRef = user.role === 'staff' ? db.collection('staffAccess').doc(user.uid) : null;
    const staffRoleRef = user.role === 'staff' ? db.collection('staffRoles').doc(user.staffRoleId) : null;
    const ownerMarkerRef = user.role === 'admin' ? db.collection('settings').doc('adminBootstrap') : null;

    await db.runTransaction(async tx => {
      const reads = [tx.get(ref)];
      if (staffAccessRef) reads.push(tx.get(staffAccessRef));
      if (staffRoleRef) reads.push(tx.get(staffRoleRef));
      if (ownerMarkerRef) reads.push(tx.get(ownerMarkerRef));
      const snapshots = await Promise.all(reads);
      const freshLeadSnapshot = snapshots[0];
      const staffAccessSnapshot = staffAccessRef ? snapshots[1] : null;
      const staffRoleSnapshot = staffRoleRef ? snapshots[2] : null;
      const ownerMarkerSnapshot = ownerMarkerRef
        ? snapshots[1]
        : null;

      if (!freshLeadSnapshot.exists) {
        throw Object.assign(new Error('Lead not found.'), { status: 404 });
      }
      const freshLead = { ...freshLeadSnapshot.data(), id: body.leadId };

      if (user.role === 'staff') {
        if (!staffAccessSnapshot?.exists || !staffRoleSnapshot?.exists) {
          throw Object.assign(new Error('Your staff access has changed. Sign in again.'), { status: 403 });
        }
        assertCurrentStaffLeadMutation(
          user,
          staffAccessSnapshot.data(),
          { id: staffRoleSnapshot.id, ...staffRoleSnapshot.data() },
          freshLead,
          requiredLeadPermission,
        );
      } else if (user.role === 'admin' && ownerMarkerSnapshot?.data()?.uid !== user.uid) {
        throw Object.assign(new Error('System Owner access changed. Sign in again.'), { status: 403 });
      }

      // Notes are only written to this backend-only subcollection.
      if (body.internal !== undefined) {
        tx.set(notesRef, {
          internal: internalValue,
          updatedAt: FieldValue.serverTimestamp(),
          updatedByUid: user.uid,
        }, { merge: true });
      }

      // Status remains on the lead document; legacy internal is deleted
      // as part of this same lead-document write.
      tx.update(ref, leadPatch);
    });;

    await audit(user, 'lead.updated', 'lead', body.leadId, {
      fields: auditFields,
    });

    // Never include an internal field in this response.
    const { internal: _legacyInternal, ...safeLead } = lead;
    return json(200, {
      ok: true,
      lead: {
        ...safeLead,
        ...(body.status !== undefined ? { status: body.status } : {}),
        updatedAt: Date.now(),
      },
    });
  } catch (error) {
    console.error('update-lead', error);
    return json(errorStatus(error), { error: error.message || 'Could not update lead.' });
  }
};
