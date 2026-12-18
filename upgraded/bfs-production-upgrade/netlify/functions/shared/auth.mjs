import { adminAuth, db } from './admin.mjs';
import { originAllowed } from './http.mjs';
import { getStaffRole, hasStaffPermission } from './staff-access.mjs';
import { normalizeAgentType } from './agent-types.mjs';
import { staffAuthTimeIsFresh } from './staff-session.mjs';
import { assertStaffRoutePermission, assertStaffLeadAccess } from './access-control.mjs';
import { isAgentSuspended } from './agent-access.mjs';

function denied(message = 'You do not have permission to perform this action.') {
  return Object.assign(new Error(message), { status: 403 });
}
function functionName(request) {
  return new URL(request.url).pathname.split('/').filter(Boolean).pop() || '';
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
    if (!access || access.active !== true || access.roleId !== roleId ||
        !staffAuthTimeIsFresh(decoded.auth_time, access.validAfter)) {
      throw denied('Your staff access has changed or been suspended. Sign in again or contact the Business Administrator.');
    }
    const staffRole = await getStaffRole(roleId);
    if (!staffRole) throw denied('Your staff role is missing or disabled. Contact the Business Administrator.');
    assertStaffRoutePermission({ role: 'staff', staffRole }, functionName(request));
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
  if (role === 'agent') {
    const [userProfileSnapshot, agentProfileSnapshot] = await Promise.all([
      db.collection('users').doc(decoded.uid).get(),
      db.collection('agentProfiles').doc(decoded.uid).get(),
    ]);
    if (isAgentSuspended({
      userProfile: userProfileSnapshot.exists ? userProfileSnapshot.data() : null,
      agentProfile: agentProfileSnapshot.exists ? agentProfileSnapshot.data() : null,
    })) {
      throw denied('This agent account is suspended. Contact the System Owner.');
    }
  }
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
    assertStaffLeadAccess(user, lead, requiredPermission);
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
