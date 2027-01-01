import { staffAuthTimeIsFresh } from './staff-session.mjs';
import { normalizeAgentType } from './agent-types.mjs';
import { withEffectiveStaffPermissions } from './staff-role-permissions.mjs';

const STAFF_ROUTE_PERMISSIONS = {
  'admin-dashboard-summary': ['dashboard.read'],
  'admin-agent-applications': ['applications.read'],
  'admin-create-agent-application': ['applications.create'],
  'admin-reset-agent-claim-code': ['applications.invitations'],
  'review-agent-application': ['applications.review'],
  'admin-payment-records': ['payments.read'],
  'admin-upi-payments': ['payments.read'],
  'admin-sync-payment-link': ['payments.attach_external'],
  'admin-upi-action': ['payments.attach_external'],
  'upi-create-order': ['payments.attach_external'],
  'upi-create-payment-link': ['payments.attach_external'],
  'update-registration-fee': ['payments.manage_fees'],
  'list-verification-questions': ['verification.read', 'verification.create', 'verification.manage_questions'],
  'manage-verification-question': ['verification.manage_questions'],
  'save-telephone-verification': ['verification.create'],
  'list-telephone-verifications': ['verification.read'],
  'get-loan-televerification': ['televerification.read'],
  'save-loan-televerification': ['televerification.create', 'televerification.update', 'televerification.outcome_update'],
  'generate-loan-televerification-pdf': ['televerification.export'],
  'create-lead': ['leads.create'],
  'update-lead': ['leads.update_all', 'leads.update_assigned'],
  'manage-lead-assignment': ['leads.assign_staff'],
  'list-workspace-leads': ['leads.read_all', 'leads.read_assigned'],
  'list-lead-files': ['files.read'],
  'create-upload-url': ['files.upload'],
  'confirm-upload': ['files.upload'],
  'create-download-url': ['files.read', 'televerification.export'],
  'delete-lead-file': ['files.delete'],
  'file-job-status': ['files.read'],
  'log-lead-share': ['leads.read_all', 'leads.read_assigned'],
  'list-application-files': ['applications.read', 'files.read'],
  'admin-staff-access': ['staff.read', 'staff.manage', 'roles.manage'],
};

function denied(message = 'You do not have permission to perform this action.') {
  return Object.assign(new Error(message), { status: 403 });
}

export function assertFileDeleteKind(user, kind) {
  if (user?.role === 'admin') return true;
  if (user?.role !== 'staff'
    || user.staffRole?.permissions?.['files.read'] !== true
    || user.staffRole?.permissions?.['files.delete'] !== true) {
    throw denied('Staff need both document read and delete permissions.');
  }
  if (kind !== 'documents') {
    throw denied('Staff may delete customer document attachments only.');
  }
  return true;
}

export function assertStaffRoutePermission(user, routeName) {
  if (user?.role === 'admin') return true;
  if (user?.role !== 'staff') throw denied();

  const required = STAFF_ROUTE_PERMISSIONS[routeName];
  const permissions = withEffectiveStaffPermissions(user.staffRole)?.permissions || {};
  if (!required || !required.some(permission => permissions[permission] === true)) {
    throw denied();
  }
  return true;
}


export function assertLeadAssignmentActorCurrent(user, access, staffRole) {
  const effectiveRole = withEffectiveStaffPermissions(staffRole);
  if (user?.role !== 'staff'
    || !user.staffRoleId
    || access?.active !== true
    || access.roleId !== user.staffRoleId
    || effectiveRole?.id !== user.staffRoleId
    || effectiveRole?.active !== true
    || !staffAuthTimeIsFresh(user.claims?.auth_time, access.validAfter)
    || effectiveRole.permissions?.['leads.assign_staff'] !== true) {
    throw denied('Your current staff session or lead-assignment permission is no longer valid. Sign in again or contact the Business Administrator.');
  }
  return true;
}

export function assertCurrentStaffLeadMutation(user, access, staffRole, lead, requiredPermission) {
  const effectiveRole = withEffectiveStaffPermissions(staffRole);
  if (user?.role !== 'staff'
    || !user.staffRoleId
    || access?.active !== true
    || access.roleId !== user.staffRoleId
    || effectiveRole?.id !== user.staffRoleId
    || effectiveRole?.active !== true
    || !staffAuthTimeIsFresh(user.claims?.auth_time, access.validAfter)) {
    throw denied('Your current staff session or lead access is no longer valid. Sign in again or contact the Business Administrator.');
  }
  return assertStaffLeadAccess({ ...user, staffRole: effectiveRole }, lead, requiredPermission);
}


export function assertCurrentStaffApplicationReview(user, access, staffRole, application, requiredPermission = 'applications.review') {
  const effectiveRole = withEffectiveStaffPermissions(staffRole);
  if (user?.role !== 'staff'
    || !user.staffRoleId
    || access?.active !== true
    || access.roleId !== user.staffRoleId
    || effectiveRole?.id !== user.staffRoleId
    || effectiveRole?.active !== true
    || !staffAuthTimeIsFresh(user.claims?.auth_time, access.validAfter)
    || effectiveRole.permissions?.[requiredPermission] !== true) {
    throw denied('Your current staff session or application-review permission is no longer valid. Sign in again or contact the Business Administrator.');
  }
  const scope = effectiveRole.agentTypeScope || 'none';
  if (scope !== 'all' && normalizeAgentType(application?.agentType) !== scope) {
    throw denied('This application belongs to a different agent programme.');
  }
  return true;
}

export function validateLeadAssigneeUids(value) {
  if (!Array.isArray(value)) {
    throw Object.assign(new Error('Choose a valid list of employee assignments.'), { status: 400 });
  }
  if (value.length > 10) {
    throw Object.assign(new Error('A lead can be assigned to at most 10 employees.'), { status: 400 });
  }
  const ids = value.map(uid => typeof uid === 'string' ? uid.trim() : '');
  if (ids.some(uid => !uid || uid.length > 128)) {
    throw Object.assign(new Error('One or more employee IDs are invalid.'), { status: 400 });
  }
  if (new Set(ids).size !== ids.length) {
    throw Object.assign(new Error('An employee can only be assigned once to the same lead.'), { status: 400 });
  }
  return ids;
}

export function normalizeLeadForAssignment(lead = {}) {
  return { ...lead, agentType: normalizeAgentType(lead.agentType) };
}

export function assertLeadAssigneeEligible(target, lead) {
  const accessIsCurrent = target?.accessActive === true
    && typeof target.accessRoleId === 'string'
    && target.accessRoleId.length > 0
    && target.accessRoleId === target.claimsStaffRoleId;

  if (target?.authRole !== 'staff'
    || target.disabled === true
    || target.emailVerified !== true
    || !accessIsCurrent
    || target.staffRole?.id !== target.accessRoleId
    || target.staffRole?.active !== true) {
    throw Object.assign(new Error('Only active, verified employee accounts can be assigned to a lead.'), { status: 409 });
  }

  const permissions = target.staffRole?.permissions || {};
  // Assignments only make sense for employees whose access is explicitly
  // limited to assigned leads. Company-wide readers already see this lead.
  if (permissions['leads.read_assigned'] !== true || permissions['leads.read_all'] === true) {
    throw Object.assign(new Error('The selected employee must have assigned-lead read access, not company-wide lead access.'), { status: 409 });
  }

  const targetScope = target.staffRole?.agentTypeScope || 'none';
  const leadScope = normalizeAgentType(lead?.agentType);
  if (targetScope !== 'all' && targetScope !== leadScope) {
    throw Object.assign(new Error('The selected employee is not authorised for this lead’s programme.'), { status: 409 });
  }
  return true;
}

export function assertCurrentStaffFileAccess(user, access, staffRole, targetType, target, kind = 'documents') {
  const effectiveRole = withEffectiveStaffPermissions(staffRole);
  if (user?.role !== 'staff'
    || !user.staffRoleId
    || access?.active !== true
    || access.roleId !== user.staffRoleId
    || effectiveRole?.id !== user.staffRoleId
    || effectiveRole?.active !== true
    || !staffAuthTimeIsFresh(user.claims?.auth_time, access.validAfter)
    || effectiveRole.permissions?.['files.read'] !== true
    || effectiveRole.permissions?.['files.delete'] !== true
    || kind !== 'documents') {
    throw denied('Your current staff session or document read/delete permissions are no longer valid.');
  }
  const current = { ...user, staffRole: effectiveRole };
  if (targetType === 'lead') return assertStaffLeadAccess(current, target, 'files.delete');
  if (targetType === 'application') {
    const scope = effectiveRole.agentTypeScope || 'none';
    if (scope !== 'all' && normalizeAgentType(target?.agentType) !== scope) {
      throw denied('This application belongs to a different agent programme.');
    }
    return true;
  }
  throw denied('Unsupported file deletion target.');
}

export function assertAdminRole(user) {
  if (user?.role !== 'admin') {
    throw denied('Only the System Owner can access this administrator-only feature.');
  }
  return user;
}

export async function requireAdminUser(request, requireUser) {
  if (typeof requireUser !== 'function') throw new TypeError('An authentication function is required.');
  const user = await requireUser(request, ['admin']);
  return assertAdminRole(user);
}

export function assertStaffLeadAccess(user, lead, requiredPermission = 'leads.read') {
  if (user?.role === 'admin') return true;
  if (user?.role !== 'staff') {
    throw denied('You do not have permission to access this customer lead.');
  }

  const staffRole = withEffectiveStaffPermissions(user.staffRole);
  const permissions = staffRole?.permissions || {};
  const assigned = lead.ownerUid === user.uid ||
    (Array.isArray(lead.assignedStaffUids) && lead.assignedStaffUids.includes(user.uid));
  const programmeScope = staffRole?.agentTypeScope || 'none';
  const leadAgentType = normalizeAgentType(lead?.agentType);
  const programmeMatches = programmeScope === 'all' || leadAgentType === programmeScope;

  if (!programmeMatches) throw denied('This lead belongs to a different agent programme.');
  if (requiredPermission === 'leads.internal_notes') {
    throw denied('Private lead notes are administrator-only.');
  }

  if (requiredPermission === 'leads.update_all') {
    if (permissions['leads.update_all'] !== true || permissions['leads.read_all'] !== true) throw denied();
    return true;
  }

  if (requiredPermission === 'leads.update_assigned') {
    if (permissions['leads.update_assigned'] !== true || permissions['leads.read_assigned'] !== true || !assigned) {
      throw denied('You can update only leads assigned to your account.');
    }
    return true;
  }

  if (requiredPermission !== 'leads.read' && permissions[requiredPermission] !== true) throw denied();
  const canReadAll = permissions['leads.read_all'] === true;
  const canReadAssigned = permissions['leads.read_assigned'] === true && assigned;
  if (!canReadAll && !canReadAssigned) throw denied('This lead is not assigned to your account.');
  return true;
}

export { STAFF_ROUTE_PERMISSIONS };
