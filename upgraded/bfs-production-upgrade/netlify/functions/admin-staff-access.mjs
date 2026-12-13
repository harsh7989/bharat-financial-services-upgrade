import { randomBytes } from 'node:crypto';
import { adminAuth, db, FieldValue } from './shared/admin.mjs';
import { requireUser, errorStatus } from './shared/auth.mjs';
import {
  canAssignStaffRole,
  ensureDefaultStaffRoles,
  getStaffRole,
  PERMISSION_CATALOG,
  validateRoleDefinition,
} from './shared/staff-access.mjs';
import { audit } from './shared/audit.mjs';
import { json, parseJson, safeString, badRequest, methodNotAllowed } from './shared/http.mjs';

const PRIMARY_OWNER_EMAIL = 'harsh.sharma@bharatfinance.capital';
const ROOT_ROLES = new Set(['admin', 'system_owner']);

function statusError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}
function can(user, permission) {
  return user.role === 'admin' || user.staffRole?.permissions?.[permission] === true;
}
async function recordAudit(actor, action, targetUid, metadata = {}) {
  try {
    await audit(actor, action, 'firebaseUser', targetUid, metadata);
  } catch (error) {
    console.error('staff access audit failed', error);
  }
}
async function writeStaffProfileAndClaims(target, role, actor) {
  if (target.disabled) throw statusError('This Firebase account is disabled. Enable it before assigning access.', 409);
  if (!target.emailVerified) throw statusError('Verify this email address before activating staff access.', 409);

  const previousClaims = target.customClaims || {};
  const nextClaims = { ...previousClaims, role: 'staff', staffRoleId: role.id };
  delete nextClaims.agentType;
  delete nextClaims.agentId;

  const profileRef = db.collection('users').doc(target.uid);
  const profileSnapshot = await profileRef.get();
  const previousProfile = profileSnapshot.exists ? profileSnapshot.data() : null;

  await profileRef.set({
    email: target.email || '',
    displayName: target.displayName || target.email || 'BFS Staff',
    role: 'staff',
    staffRoleId: role.id,
    staffStatus: 'active',
    staffRoleAssignedAt: FieldValue.serverTimestamp(),
    staffRoleAssignedByUid: actor.uid,
    staffRoleAssignedByEmail: actor.email || '',
    pendingStaffRoleId: FieldValue.delete(),
    agentType: FieldValue.delete(),
    agentId: FieldValue.delete(),
    updatedAt: FieldValue.serverTimestamp(),
  }, { merge: true });

  try {
    await adminAuth.setCustomUserClaims(target.uid, nextClaims);
  } catch (error) {
    try {
      const fields = [
        'email','displayName','role','staffRoleId','staffStatus',
        'staffRoleAssignedAt','staffRoleAssignedByUid','staffRoleAssignedByEmail',
        'pendingStaffRoleId','agentType','agentId','updatedAt',
      ];
      if (previousProfile) {
        const rollback = Object.fromEntries(fields.map(field => [
          field,
          Object.prototype.hasOwnProperty.call(previousProfile, field)
            ? previousProfile[field]
            : FieldValue.delete(),
        ]));
        await profileRef.set(rollback, { merge: true });
      } else {
        await profileRef.delete();
      }
    } catch (rollbackError) {
      console.error('staff profile rollback failed', rollbackError);
    }
    throw error;
  }
}
async function setPendingStaffRole(target, role, actor, newlyCreated) {
  const verificationLink = await adminAuth.generateEmailVerificationLink(target.email);
  const passwordSetupLink = newlyCreated
    ? await adminAuth.generatePasswordResetLink(target.email)
    : null;
  const previousClaims = target.customClaims || {};
  const nextClaims = { ...previousClaims, role: 'staff_pending' };
  delete nextClaims.staffRoleId;
  delete nextClaims.agentType;
  delete nextClaims.agentId;

  const profileRef = db.collection('users').doc(target.uid);
  await profileRef.set({
    email: target.email || '',
    displayName: target.displayName || target.email || 'BFS Staff',
    role: 'staff_pending',
    staffStatus: 'pending_verification',
    pendingStaffRoleId: role.id,
    staffInvitedByUid: actor.uid,
    staffInvitedByEmail: actor.email || '',
    updatedAt: FieldValue.serverTimestamp(),
  }, { merge: true });
  await adminAuth.setCustomUserClaims(target.uid, nextClaims);
  return { verificationLink, passwordSetupLink };
}
async function getManagedAccounts() {
  const users = [];
  let pageToken;
  // The admin UI is intended for a small internal workforce; cap enumeration
  // to five pages and do not expose unrelated applicants or agent accounts.
  for (let page = 0; page < 5; page += 1) {
    const result = await adminAuth.listUsers(1000, pageToken);
    for (const user of result.users) {
      const claims = user.customClaims || {};
      if (!['staff', 'staff_pending', 'admin'].includes(claims.role)) continue;
      const profileSnap = claims.role === 'admin'
        ? null
        : await db.collection('users').doc(user.uid).get();
      const profile = profileSnap?.exists ? profileSnap.data() : {};
      users.push({
        uid: user.uid,
        email: user.email || '',
        displayName: user.displayName || profile.displayName || user.email || 'Staff member',
        emailVerified: Boolean(user.emailVerified),
        disabled: Boolean(user.disabled),
        role: claims.role,
        staffRoleId: claims.staffRoleId || profile.staffRoleId || profile.pendingStaffRoleId || null,
        staffStatus: profile.staffStatus || (user.disabled ? 'suspended' : claims.role === 'admin' ? 'system_owner' : claims.role),
        isSystemOwner: claims.role === 'admin',
      });
    }
    pageToken = result.pageToken;
    if (!pageToken) break;
  }
  return users.sort((a, b) => a.displayName.localeCompare(b.displayName));
}
async function currentActor(request) {
  const actor = await requireUser(request, ['admin', 'staff']);
  if (!can(actor, 'staff.read') && !can(actor, 'staff.manage') && !can(actor, 'roles.manage')) {
    throw statusError('You do not have permission to manage staff access.', 403);
  }
  return actor;
}
async function ensureCanAssign(actor, role) {
  if (!can(actor, 'staff.manage')) throw statusError('You do not have permission to assign staff roles.', 403);
  if (!canAssignStaffRole(actor, role)) {
    throw statusError('You cannot grant a role with permissions or data scope wider than your own.', 403);
  }
}

export default async request => {
  if (!['GET', 'POST'].includes(request.method)) return methodNotAllowed('GET, POST');
  try {
    const actor = await currentActor(request);
    await ensureDefaultStaffRoles();

    if (request.method === 'GET') {
      const roleSnap = await db.collection('staffRoles').get();
      const roles = roleSnap.docs
        .map(doc => ({ id: doc.id, ...doc.data() }))
        .filter(role => role.active !== false)
        .sort((a, b) => String(a.name).localeCompare(String(b.name)));
      const users = can(actor, 'staff.read') || can(actor, 'staff.manage')
        ? await getManagedAccounts()
        : [];
      return json(200, {
        users,
        roles,
        permissionCatalog: PERMISSION_CATALOG,
        canManageStaff: can(actor, 'staff.manage'),
        canManageRoles: can(actor, 'roles.manage'),
      });
    }

    const body = await parseJson(request);
    if (!body || typeof body.action !== 'string') return badRequest('Choose a valid staff-access action.');
    const action = body.action;
    await rateLimitSafe(actor);

    if (action === 'create-role' || action === 'update-role') {
      if (!can(actor, 'roles.manage')) throw statusError('You do not have permission to edit role templates.', 403);
      const definition = validateRoleDefinition(body.role, actor);
      const roleRef = db.collection('staffRoles').doc(definition.id);
      const existing = await roleRef.get();
      if (action === 'create-role' && existing.exists) throw statusError('That role ID already exists.', 409);
      if (action === 'update-role' && !existing.exists) throw statusError('Role not found.', 404);
      if (existing.exists && existing.data().builtIn) throw statusError('Built-in role templates cannot be overwritten. Create a custom role instead.', 409);
      await roleRef.set({
        ...definition,
        active: true,
        builtIn: false,
        updatedAt: FieldValue.serverTimestamp(),
        ...(existing.exists ? {} : { createdAt: FieldValue.serverTimestamp(), createdByUid: actor.uid }),
      }, { merge: true });
      await recordAudit(actor, 'staff-role.' + action, definition.id, { name: definition.name });
      return json(200, { ok: true, roleId: definition.id });
    }

    if (!can(actor, 'staff.manage')) throw statusError('You do not have permission to manage staff accounts.', 403);
    const email = safeString(body.email, 160).toLowerCase();
    const displayName = safeString(body.displayName, 100);
    const targetRoleId = safeString(body.roleId, 60);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return badRequest('Enter a valid employee email address.');
    if (email === PRIMARY_OWNER_EMAIL) throw statusError('The System Owner account cannot be changed from Staff & Permissions.', 403);

    let targetRole = await getStaffRole(targetRoleId);
    if (!targetRole) return badRequest('Choose an active staff role.');
    await ensureCanAssign(actor, targetRole);

    let target;
    let newlyCreated = false;
    try {
      target = await adminAuth.getUserByEmail(email);
    } catch (error) {
      if (error.code !== 'auth/user-not-found') throw error;
      target = await adminAuth.createUser({
        email,
        displayName: displayName || email.split('@')[0],
        password: randomBytes(32).toString('base64url') + 'A1!',
        emailVerified: false,
        disabled: false,
      });
      newlyCreated = true;
    }

    const targetRoleClaim = target.customClaims?.role || 'unassigned';
    if (ROOT_ROLES.has(targetRoleClaim) || ['agent', 'applicant'].includes(targetRoleClaim)) {
      throw statusError('This email already belongs to a System Owner, active agent or applicant account. Use a separate employee account.', 409);
    }
    if (target.disabled) throw statusError('This Firebase account is disabled. Enable it before assigning staff access.', 409);

    if (!target.emailVerified) {
      const links = await setPendingStaffRole(target, targetRole, actor, newlyCreated);
      await recordAudit(actor, 'staff.invited', target.uid, { email, roleId: targetRole.id, newAuthAccount: newlyCreated });
      return json(200, {
        ok: true, pendingVerification: true, newAuthAccount: newlyCreated,
        email, displayName: target.displayName || displayName,
        roleId: targetRole.id, roleName: targetRole.name,
        verificationLink: links.verificationLink,
        passwordSetupLink: links.passwordSetupLink,
        message: newlyCreated
          ? 'Employee account created. Send both one-time links privately: the employee sets a password and verifies the same email before you activate access.'
          : 'The existing employee account must verify its email before the role can be activated.',
      });
    }

    await writeStaffProfileAndClaims(target, targetRole, actor);
    await recordAudit(actor, 'staff.role-assigned', target.uid, { email, roleId: targetRole.id });
    return json(200, {
      ok: true, activated: true, email, roleId: targetRole.id, roleName: targetRole.name,
      message: 'Staff role assigned. The employee must sign out and sign back in to refresh permissions.',
    });
  } catch (error) {
    console.error('admin-staff-access', error);
    return json(errorStatus(error), { error: error.message || 'Could not manage staff access.' });
  }
};

async function rateLimitSafe(actor) {
  const { rateLimit } = await import('./shared/rate-limit.mjs');
  await rateLimit(actor, 'staff-access-management', 30, 60 * 60 * 1000);
}
