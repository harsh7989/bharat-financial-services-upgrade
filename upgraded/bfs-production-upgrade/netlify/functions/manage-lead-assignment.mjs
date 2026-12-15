import { randomUUID } from 'node:crypto';
import { adminAuth, db, FieldValue } from './shared/admin.mjs';
import { requireUser, getLeadForUser, errorStatus } from './shared/auth.mjs';
import { assertLeadAssignmentActorCurrent, assertLeadAssigneeEligible, assertStaffLeadAccess, validateLeadAssigneeUids } from './shared/access-control.mjs';
import { getStaffRole } from './shared/staff-access.mjs';
import { normalizeLeadForAssignment } from './shared/access-control.mjs';
import { rateLimit } from './shared/rate-limit.mjs';
import { json, parseJson, safeString, badRequest, methodNotAllowed } from './shared/http.mjs';

function statusError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function assignedUidsFromLead(lead = {}) {
  if (!Array.isArray(lead.assignedStaffUids)) return [];
  return [...new Set(lead.assignedStaffUids
    .filter(uid => typeof uid === 'string')
    .map(uid => uid.trim())
    .filter(uid => uid && uid.length <= 128))].sort();
}

function sameUids(left, right) {
  return left.length === right.length && left.every((uid, index) => uid === right[index]);
}

async function getVerifiedStaffCandidate(uid, lead, roleCache = new Map()) {
  let authUser;
  try {
    authUser = await adminAuth.getUser(uid);
  } catch (error) {
    if (error?.code === 'auth/user-not-found') return null;
    throw error;
  }

  const claims = authUser.customClaims || {};
  if (claims.role !== 'staff' || typeof claims.staffRoleId !== 'string'
    || authUser.disabled || !authUser.emailVerified) return null;

  const accessRef = db.collection('staffAccess').doc(uid);
  const accessSnap = await accessRef.get();
  if (!accessSnap.exists) return null;
  const access = accessSnap.data();
  if (access.active !== true || access.roleId !== claims.staffRoleId) return null;

  let rolePromise = roleCache.get(access.roleId);
  if (!rolePromise) {
    rolePromise = getStaffRole(access.roleId);
    roleCache.set(access.roleId, rolePromise);
  }
  const staffRole = await rolePromise;
  if (!staffRole) return null;

  const candidate = {
    authRole: claims.role,
    claimsStaffRoleId: claims.staffRoleId,
    disabled: authUser.disabled,
    emailVerified: authUser.emailVerified,
    accessActive: access.active,
    accessRoleId: access.roleId,
    staffRole,
  };
  try {
    assertLeadAssigneeEligible(candidate, lead);
  } catch (error) {
    if (error?.status === 409 || error?.status === 403) return null;
    throw error;
  }

  return {
    uid,
    email: authUser.email || '',
    displayName: safeString(authUser.displayName || authUser.email || 'BFS employee', 100),
    roleId: staffRole.id,
    roleName: safeString(staffRole.name || 'BFS employee', 80),
    claimsStaffRoleId: claims.staffRoleId,
    emailVerified: authUser.emailVerified,
    disabled: authUser.disabled,
    accessRef,
    roleRef: db.collection('staffRoles').doc(staffRole.id),
  };
}

async function listEligibleEmployees(lead) {
  const accessSnapshot = await db.collection('staffAccess').where('active', '==', true).get();
  const roleCache = new Map();
  const employees = [];
  const docs = accessSnapshot.docs;

  // Limit concurrent Firebase Auth lookups; the staff directory is intentionally
  // scoped to active employees and this one lead's programme.
  for (let index = 0; index < docs.length; index += 10) {
    const batch = docs.slice(index, index + 10);
    const results = await Promise.all(batch.map(doc =>
      getVerifiedStaffCandidate(doc.id, lead, roleCache)
    ));
    employees.push(...results.filter(Boolean));
  }

  return employees
    .map(({ uid, email, displayName, roleId, roleName }) => ({
      uid, email, displayName, roleId, roleName,
    }))
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
}

export default async request => {
  if (!['GET', 'POST'].includes(request.method)) return methodNotAllowed('GET, POST');

  try {
    const user = await requireUser(request, ['admin', 'staff']);
    await rateLimit(user, request.method === 'GET' ? 'manage-lead-assignment-read' : 'manage-lead-assignment-write',
      request.method === 'GET' ? 120 : 30, 60 * 60 * 1000);

    if (request.method === 'GET') {
      const leadId = safeString(new URL(request.url).searchParams.get('leadId'), 60);
      const { lead } = await getLeadForUser(user, leadId, 'leads.assign_staff');
      const eligibleStaff = await listEligibleEmployees(lead);
      return json(200, {
        ok: true,
        leadId,
        assignedStaffUids: assignedUidsFromLead(lead),
        eligibleStaff,
        maxAssignees: 10,
      });
    }

    const body = await parseJson(request);
    if (!body) return badRequest('Invalid request body.');

    const leadId = safeString(body.leadId, 60);
    const requestedStaffUids = validateLeadAssigneeUids(body.assignedStaffUids).sort();
    const expectedStaffUids = validateLeadAssigneeUids(body.expectedAssignedStaffUids).sort();
    const { ref: leadRef, lead } = await getLeadForUser(user, leadId, 'leads.assign_staff');

    const roleCache = new Map();
    const selectedEmployees = await Promise.all(requestedStaffUids.map(uid =>
      getVerifiedStaffCandidate(uid, lead, roleCache)
    ));
    if (selectedEmployees.some(employee => !employee)) {
      throw statusError('One or more selected employees are inactive, unverified, or not authorised for this lead’s programme. Refresh the list and try again.', 409);
    }

    const accessRefs = selectedEmployees.map(employee => employee.accessRef);
    const roleRefsById = new Map(selectedEmployees.map(employee => [employee.roleId, employee.roleRef]));
    const roleIds = [...roleRefsById.keys()];
    const roleRefs = roleIds.map(roleId => roleRefsById.get(roleId));
    const auditRef = db.collection('auditLogs').doc(randomUUID());
    const notificationRefs = new Map(requestedStaffUids.map(uid => [uid, db.collection('notifications').doc()]));

    let result;
    await db.runTransaction(async transaction => {
      const leadSnapshot = await transaction.get(leadRef);
      if (!leadSnapshot.exists) throw statusError('Lead not found.', 404);
      const storedLead = { ...leadSnapshot.data(), id: leadId };
      const currentLead = normalizeLeadForAssignment(storedLead);
      const leadTypeChanged = storedLead.agentType !== currentLead.agentType;
      let currentActor = user;
      if (user.role === 'staff') {
        const actorAccessRef = db.collection('staffAccess').doc(user.uid);
        const actorRoleRef = db.collection('staffRoles').doc(user.staffRoleId);
        const [actorAccessSnapshot, actorRoleSnapshot] = await Promise.all([
          transaction.get(actorAccessRef),
          transaction.get(actorRoleRef),
        ]);
        const actorAccess = actorAccessSnapshot.exists ? actorAccessSnapshot.data() : null;
        const actorRole = actorRoleSnapshot.exists
          ? { id: actorRoleSnapshot.id, ...actorRoleSnapshot.data() }
          : null;
        assertLeadAssignmentActorCurrent(user, actorAccess, actorRole);
        currentActor = { ...user, staffRole: actorRole };
      } else {
        const ownerMarker = await transaction.get(db.collection('settings').doc('adminBootstrap'));
        if (!ownerMarker.exists || ownerMarker.data()?.uid !== user.uid) {
          throw statusError('Only the configured System Owner can assign employees to leads.', 403);
        }
      }
      assertStaffLeadAccess(currentActor, currentLead, 'leads.assign_staff');

      const currentAssigned = assignedUidsFromLead(currentLead);
      if (!sameUids(currentAssigned, expectedStaffUids)) {
        throw statusError('Lead assignments changed after you opened this panel. Refresh the lead and review the latest assignments.', 409);
      }

      const accessSnapshots = await Promise.all(accessRefs.map(ref => transaction.get(ref)));
      const roleSnapshots = await Promise.all(roleRefs.map(ref => transaction.get(ref)));
      const rolesById = new Map(roleSnapshots.map(snapshot => [snapshot.id, snapshot]));

      selectedEmployees.forEach((employee, index) => {
        const accessSnapshot = accessSnapshots[index];
        const access = accessSnapshot.exists ? accessSnapshot.data() : null;
        const roleSnapshot = rolesById.get(employee.roleId);
        const staffRole = roleSnapshot?.exists
          ? { id: roleSnapshot.id, ...roleSnapshot.data() }
          : null;
        const target = {
          authRole: 'staff',
          claimsStaffRoleId: employee.claimsStaffRoleId,
          disabled: employee.disabled,
          emailVerified: employee.emailVerified,
          accessActive: access?.active === true,
          accessRoleId: access?.roleId || null,
          staffRole,
        };
        assertLeadAssigneeEligible(target, currentLead);
      });

      const added = requestedStaffUids.filter(uid => !currentAssigned.includes(uid));
      const removed = currentAssigned.filter(uid => !requestedStaffUids.includes(uid));

      if (added.length || removed.length || leadTypeChanged) {
        transaction.update(leadRef, {
          assignedStaffUids: requestedStaffUids,
          agentType: currentLead.agentType,
          updatedAt: FieldValue.serverTimestamp(),
        });
        transaction.set(auditRef, {
          actorUid: user.uid,
          actorEmail: user.email || '',
          actorRole: user.role,
          action: added.length || removed.length
            ? 'lead.staff-assignment-updated'
            : 'lead.programme-type-normalized-for-assignment',
          targetType: 'lead',
          targetId: leadId,
          metadata: {
            addedStaffUids: added,
            removedStaffUids: removed,
            ...(leadTypeChanged ? {
              normalizedAgentType: {
                from: storedLead.agentType ?? null,
                to: currentLead.agentType,
              },
            } : {}),
          },
          createdAt: FieldValue.serverTimestamp(),
        });

        for (const uid of added) {
          transaction.set(notificationRefs.get(uid), {
            recipientUid: uid,
            recipientRole: 'staff',
            title: 'Customer lead assigned to you',
            message: `Lead ${leadId} has been assigned to you.`,
            leadId,
            byUid: user.uid,
            createdAt: FieldValue.serverTimestamp(),
            read: false,
          });
        }
      }

      result = {
        ok: true,
        leadId,
        assignedStaffUids: requestedStaffUids,
        addedCount: added.length,
        removedCount: removed.length,
        message: added.length || removed.length
          ? 'Lead assignments saved successfully.'
          : leadTypeChanged
            ? 'The lead programme was normalized and saved.'
            : 'No assignment changes were needed.',
      };
    });

    return json(200, result);
  } catch (error) {
    console.error('manage-lead-assignment', error);
    return json(errorStatus(error), { error: error.message || 'Could not update lead assignments.' });
  }
};
