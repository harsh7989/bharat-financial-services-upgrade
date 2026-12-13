import { adminAuth, db } from './admin.mjs';
import { originAllowed } from './http.mjs';
import { getStaffRole, hasStaffPermission } from './staff-access.mjs';
import { normalizeAgentType } from './agent-types.mjs';

const STAFF_ROUTE_PERMISSIONS = {
  'admin-dashboard-summary': ['dashboard.read'],
  'admin-agent-applications': ['applications.read'],
  'admin-create-agent-application': ['applications.create'],
  'admin-reset-agent-claim-code': ['applications.invitations'],
  'review-agent-application': ['applications.review'],
  'admin-payment-records': ['payments.read'],
  'admin-sync-payment-link': ['payments.attach_external'],
  'update-registration-fee': ['payments.manage_fees'],
  'list-verification-questions': ['verification.read', 'verification.manage_questions'],
  'manage-verification-question': ['verification.manage_questions'],
  'save-telephone-verification': ['verification.create'],
  'list-telephone-verifications': ['verification.read'],
  'create-lead': ['leads.create'],
  'update-lead': ['leads.update_all', 'leads.update_assigned', 'leads.internal_notes'],
  'get-lead-internal-notes': ['leads.internal_notes'],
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
function functionName(request) {
  return new URL(request.url).pathname.split('/').filter(Boolean).pop() || '';
}
function matchesAny(permissions, required) {
  return required.some(permission => permissions?.[permission] === true);
}

export async function requireUser(request, allowedRoles = []) {
  if (!originAllowed(request)) throw denied('Request origin is not allowed.');
  const header = request.headers.get('authorization') || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) throw Object.assign(new Error('Sign in is required.'), { status: 401 });
  let decoded;
  try { decoded = await adminAuth.verifyIdToken(match[1], true); }
  catch { throw Object.assign(new Error('Your session is invalid or expired. Please sign in again.'), { status: 401 }); }

  const role = typeof decoded.role === 'string' ? decoded.role : 'unassigned';
  if (role === 'staff') {
    if (!allowedRoles.includes('admin') && !allowedRoles.includes('staff')) throw denied();
    const roleId = String(decoded.staffRoleId || '');
    const accessSnap = await db.collection('staffAccess').doc(decoded.uid).get();
    const access = accessSnap.exists ? accessSnap.data() : null;
    const tokenAuthTime = Number(decoded.auth_time || 0);
    if (!access || access.active !== true || access.roleId !== roleId ||
        !Number.isFinite(Number(access.validAfter)) || tokenAuthTime <= Number(access.validAfter)) {
      throw denied('Your staff access has changed or been suspended. Sign in again or contact the Business Administrator.');
    }
    const staffRole = await getStaffRole(roleId);
    if (!staffRole) throw denied('Your staff role is missing or disabled. Contact the Business Administrator.');
    const required = STAFF_ROUTE_PERMISSIONS[functionName(request)];
    if (!required || !matchesAny(staffRole.permissions || {}, required)) throw denied();
    return {
      uid: decoded.uid,
      email: decoded.email || '',
      role: 'staff',
      claims: decoded,
      staffRoleId: roleId,
      staffRole,
      staffPermissions: Object.keys(staffRole.permissions || {}).filter(key => staffRole.permissions[key] === true),
      agentTypeScope: staffRole.agentTypeScope || 'all',
      leadScope: staffRole.leadScope || 'assigned',
    };
  }

  if (role === 'admin') {
    const ownerMarker = await db.collection('settings').doc('adminBootstrap').get();
    if (!ownerMarker.exists || ownerMarker.data()?.uid !== decoded.uid) {
      throw denied('This account is not the configured System Owner.');
    }
  }
  if (allowedRoles.length && !allowedRoles.includes(role)) throw denied();
  return { uid: decoded.uid, email: decoded.email || '', role, claims: decoded };
}

export async function getLeadForUser(user, leadId, requiredPermission = 'leads.read') {
  if (!/^BFS-[A-Z0-9-]{4,45}$/.test(String(leadId || ''))) {
    throw Object.assign(new Error('Invalid lead ID.'), { status: 400 });
  }
  const ref = db.collection('leads').doc(leadId);
  const snap = await ref.get();
  if (!snap.exists) throw Object.assign(new Error('Lead not found.'), { status: 404 });
  const lead = snap.data();
  if (user.role === 'admin') return { ref, lead: { ...lead, id: leadId } };
  if (user.role === 'agent') {
    if (lead.ownerUid !== user.uid) throw denied('You do not have access to this customer lead.');
    return { ref, lead: { ...lead, id: leadId } };
  }
  if (user.role === 'staff') {
    const p = user.staffRole?.permissions || {};
    const assigned = lead.ownerUid === user.uid ||
      (Array.isArray(lead.assignedStaffUids) && lead.assignedStaffUids.includes(user.uid));
    const programmeScope = user.staffRole?.agentTypeScope || 'none';
    const programmeMatches = programmeScope === 'all' || lead.agentType === programmeScope ||
      (!lead.agentType && assigned);
    if (!programmeMatches) throw denied('This lead belongs to a different agent programme.');
    if (requiredPermission === 'leads.update_all') {
      if (p['leads.update_all'] !== true || p['leads.read_all'] !== true) throw denied();
    } else if (requiredPermission === 'leads.update_assigned') {
      if (p['leads.update_assigned'] !== true || p['leads.read_assigned'] !== true || !assigned) {
        throw denied('You can update only leads assigned to your account.');
      }
    } else if (requiredPermission === 'leads.internal_notes') {
      if (p['leads.internal_notes'] !== true) throw denied();
      if (p['leads.read_all'] !== true && !(p['leads.read_assigned'] === true && assigned)) throw denied('You do not have access to this lead.');
    } else {
      if (requiredPermission !== 'leads.read' && p[requiredPermission] !== true) throw denied();
      const canReadAll = p['leads.read_all'] === true;
      const canReadAssigned = p['leads.read_assigned'] === true && assigned;
      if (!canReadAll && !canReadAssigned) throw denied('This lead is not assigned to your account.');
    }
    return { ref, lead: { ...lead, id: leadId } };
  }
  throw denied('You do not have permission to access this customer lead.');
}

export async function getApplicationForUser(user, applicationId, requiredPermission = 'applications.read') {
  const ref = db.collection('agentApplications').doc(String(applicationId || ''));
  const snap = await ref.get();
  if (!snap.exists) throw Object.assign(new Error('Agent application not found.'), { status: 404 });
  const application = snap.data();
  if (user.role === 'admin') return { ref, application, snap };
  if (user.role !== 'staff' || !hasStaffPermission(user, requiredPermission)) {
    throw denied('You do not have permission to access this agent application.');
  }
  const scope = user.staffRole?.agentTypeScope || 'none';
  if (scope !== 'all' && scope !== normalizeAgentType(application.agentType)) {
    throw denied('This staff role is limited to a different agent programme.');
  }
  return { ref, application, snap };
}

export function errorStatus(error) {
  return Number.isInteger(error?.status) ? error.status : 500;
}
