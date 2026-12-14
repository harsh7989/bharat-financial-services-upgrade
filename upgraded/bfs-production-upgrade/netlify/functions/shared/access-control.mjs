const STAFF_ROUTE_PERMISSIONS = {
  'admin-dashboard-summary': ['dashboard.read'],
  'admin-agent-applications': ['applications.read'],
  'admin-create-agent-application': ['applications.create'],
  'admin-reset-agent-claim-code': ['applications.invitations'],
  'review-agent-application': ['applications.review'],
  'admin-payment-records': ['payments.read'],
  'admin-sync-payment-link': ['payments.attach_external'],
  'update-registration-fee': ['payments.manage_fees'],
  'list-verification-questions': ['verification.read', 'verification.create', 'verification.manage_questions'],
  'manage-verification-question': ['verification.manage_questions'],
  'save-telephone-verification': ['verification.create'],
  'list-telephone-verifications': ['verification.read'],
  'create-lead': ['leads.create'],
  'update-lead': ['leads.update_all', 'leads.update_assigned'],
  'list-lead-files': ['files.read'],
  'create-upload-url': ['files.upload'],
  'confirm-upload': ['files.upload'],
  'create-download-url': ['files.read'],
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
  const permissions = user.staffRole?.permissions || {};
  if (!required || !required.some(permission => permissions[permission] === true)) {
    throw denied();
  }
  return true;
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

  const permissions = user.staffRole?.permissions || {};
  const assigned = lead.ownerUid === user.uid ||
    (Array.isArray(lead.assignedStaffUids) && lead.assignedStaffUids.includes(user.uid));
  const programmeScope = user.staffRole?.agentTypeScope || 'none';
  // Match normalizeAgentType(): legacy or unrecognized lead types default to CSC.
  const leadAgentType = lead.agentType === 'sales' ? 'sales' : 'csc';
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
