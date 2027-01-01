import { randomBytes } from 'node:crypto';
import { nextStaffValidAfter } from './shared/staff-session.mjs';
import { adminAuth, db, FieldValue } from './shared/admin.mjs';
import { requireUser, errorStatus } from './shared/auth.mjs';
import { withEffectiveStaffPermissionsForList } from './shared/staff-role-permissions.mjs';
import {
  canAssignStaffRole,
  ensureDefaultStaffRoles,
  getStaffRole,
  PERMISSION_CATALOG,
  validateRoleDefinition,
} from './shared/staff-access.mjs';
import { audit } from './shared/audit.mjs';
import { assertStaffInvitationEmailConfigured, sendStaffInvitationEmail } from './shared/staff-invitations.mjs';
import { json, parseJson, safeString, badRequest, methodNotAllowed } from './shared/http.mjs';

const PRIMARY_OWNER_EMAIL = String(process.env.PRIMARY_ADMIN_EMAIL || 'harsh.sharma@bharatfinance.capital').trim().toLowerCase();
const OWNER_EMAILS = new Set([PRIMARY_OWNER_EMAIL, 'harsh.sharma@bharatfinance.capital'].filter(Boolean));
const ROOT_ROLES = new Set(['system_owner']);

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
  for (const key of ['admin','systemOwner','system_owner','superAdmin','super_admin','isAdmin']) delete nextClaims[key];

  const profileRef = db.collection('users').doc(target.uid);
  const accessRef = db.collection('staffAccess').doc(target.uid);
  const profileSnapshot = await profileRef.get();
  const previousProfile = profileSnapshot.exists ? profileSnapshot.data() : null;

  // Block the old permission snapshot before changing claims.
  await accessRef.set({
    active: false, roleId: role.id, validAfter: nextStaffValidAfter(),
    status: 'updating', updatedAt: FieldValue.serverTimestamp(),
  }, { merge: true });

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
    staffPasswordSetupRequired: FieldValue.delete(),
    agentType: FieldValue.delete(),
    agentId: FieldValue.delete(),
    updatedAt: FieldValue.serverTimestamp(),
  }, { merge: true });

  try {
    await adminAuth.setCustomUserClaims(target.uid, nextClaims);
    try {
      await adminAuth.revokeRefreshTokens(target.uid);
    } catch (revokeError) {
      await adminAuth.updateUser(target.uid, { disabled: true }).catch(() => {});
      await profileRef.set({ staffStatus: 'suspended', updatedAt: FieldValue.serverTimestamp() }, { merge: true }).catch(() => {});
      await accessRef.set({ active: false, status: 'suspended', updatedAt: FieldValue.serverTimestamp() }, { merge: true }).catch(() => {});
      throw statusError('The role was changed but existing sessions could not be revoked. The account has been disabled for safety; resume it after checking Firebase.', 503);
    }
    await accessRef.set({
      active: true, roleId: role.id, validAfter: nextStaffValidAfter(),
      status: 'active', updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
  } catch (error) {
    await accessRef.set({ active: false, status: 'suspended', updatedAt: FieldValue.serverTimestamp() }, { merge: true }).catch(() => {});
    try {
      const fields = [
        'email','displayName','role','staffRoleId','staffStatus',
        'staffRoleAssignedAt','staffRoleAssignedByUid','staffRoleAssignedByEmail',
        'pendingStaffRoleId','staffPasswordSetupRequired','agentType','agentId','updatedAt',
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
  const profileRef = db.collection('users').doc(target.uid);
  const previousProfile = await profileRef.get();
  const passwordSetupRequired = newlyCreated || previousProfile.data()?.staffPasswordSetupRequired === true || target.customClaims?.role === 'staff_pending';
  const verificationLink = await adminAuth.generateEmailVerificationLink(target.email);
  const passwordSetupLink = passwordSetupRequired
    ? await adminAuth.generatePasswordResetLink(target.email)
    : null;
  const previousClaims = target.customClaims || {};
  const nextClaims = { ...previousClaims, role: 'staff_pending' };
  delete nextClaims.staffRoleId;
  delete nextClaims.agentType;
  delete nextClaims.agentId;
  for (const key of ['admin','systemOwner','system_owner','superAdmin','super_admin','isAdmin']) delete nextClaims[key];

  const accessRef = db.collection('staffAccess').doc(target.uid);
  await accessRef.set({
    active: false, roleId: role.id, validAfter: nextStaffValidAfter(),
    status: 'pending_verification', updatedAt: FieldValue.serverTimestamp(),
  }, { merge: true });

  await profileRef.set({
    email: target.email || '',
    displayName: target.displayName || target.email || 'BFS Staff',
    role: 'staff_pending',
    staffStatus: 'pending_verification',
    pendingStaffRoleId: role.id,
    staffPasswordSetupRequired: passwordSetupRequired,
    staffInvitedByUid: actor.uid,
    staffInvitedByEmail: actor.email || '',
    updatedAt: FieldValue.serverTimestamp(),
  }, { merge: true });
  await adminAuth.setCustomUserClaims(target.uid, nextClaims);
  try {
    await adminAuth.revokeRefreshTokens(target.uid);
  } catch (revokeError) {
    await adminAuth.updateUser(target.uid, { disabled: true }).catch(() => {});
    await accessRef.set({ active: false, status: 'suspended', updatedAt: FieldValue.serverTimestamp() }, { merge: true }).catch(() => {});
    throw statusError('Existing sessions could not be revoked. The employee account has been disabled for safety.', 503);
  }
  return { verificationLink, passwordSetupLink };
}
async function getManagedAccounts() {
  const ownerMarker = await db.collection('settings').doc('adminBootstrap').get();
  const ownerUid = ownerMarker.exists ? ownerMarker.data()?.uid : null;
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
      const accessSnap = claims.role === 'staff'
        ? await db.collection('staffAccess').doc(user.uid).get()
        : null;
      const access = accessSnap?.exists ? accessSnap.data() : null;
      const accessNeedsReactivation = claims.role === 'staff' &&
        (!access || access.active !== true || access.roleId !== claims.staffRoleId || !Number.isFinite(Number(access.validAfter)));
      const profile = profileSnap?.exists ? profileSnap.data() : {};
      users.push({
        uid: user.uid,
        email: user.email || '',
        displayName: user.displayName || profile.displayName || user.email || 'Staff member',
        emailVerified: Boolean(user.emailVerified),
        disabled: Boolean(user.disabled),
        role: claims.role,
        staffRoleId: claims.staffRoleId || profile.staffRoleId || profile.pendingStaffRoleId || null,
        passwordSetupRequired: profile.staffPasswordSetupRequired === true,
        staffStatus: user.disabled ? 'suspended' : accessNeedsReactivation ? 'needs_reactivation' :
          profile.staffStatus || (claims.role === 'admin' ? 'legacy_admin' : claims.role),
        isSystemOwner: user.uid === ownerUid || OWNER_EMAILS.has(String(user.email || '').toLowerCase()) || claims.role === 'admin',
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
      const roles = withEffectiveStaffPermissionsForList(roleSnap.docs
        .map(doc => ({ id: doc.id, ...doc.data() }))
        .filter(role => role.active !== false))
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
      if (action === 'create-role') {
        try {
          await roleRef.create({
            ...definition,
            active: true,
            builtIn: false,
            createdAt: FieldValue.serverTimestamp(),
            createdByUid: actor.uid,
            updatedAt: FieldValue.serverTimestamp(),
          });
        } catch (err) {
          const isConflict =
            err?.code === 6 ||
            err?.code === 'already-exists' ||
            /already exists/i.test(String(err?.message || ''));
          if (isConflict) throw statusError('That role ID already exists.', 409);
          throw err;
        }
      } else {
        const existing = await roleRef.get();
        if (!existing.exists) throw statusError('Role not found.', 404);
        if (existing.data().builtIn) throw statusError('Built-in role templates cannot be overwritten. Create a custom role instead.', 409);
        // Use update() so the nested `permissions` map is replaced in full (merge:true would keep revoked keys).
        await roleRef.update({
          name: definition.name,
          description: definition.description,
          agentTypeScope: definition.agentTypeScope,
          leadScope: definition.leadScope,
          permissions: definition.permissions,
          active: true,
          builtIn: false,
          updatedAt: FieldValue.serverTimestamp(),
        });
      }
      await recordAudit(actor, 'staff-role.' + action, definition.id, { name: definition.name });
      return json(200, { ok: true, roleId: definition.id });
    }

    if (!can(actor, 'staff.manage')) throw statusError('You do not have permission to manage staff accounts.', 403);
    const requestedUid = safeString(body.uid, 128);
    const lifecycleActions = ['suspend', 'resume', 'revoke', 'toggle'];
    const isLifecycleByUid = lifecycleActions.includes(action) && Boolean(requestedUid);
    const emailInput = safeString(body.email, 160).toLowerCase();
    if (!isLifecycleByUid) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailInput)) return badRequest('Enter a valid employee email address.');
      if (OWNER_EMAILS.has(emailInput)) throw statusError('The System Owner account cannot be changed from Staff & Permissions.', 403);
    }

    const invitationActions = ['create-or-assign', 'resend-verification', 'activate-role'];
    let targetRole = null;
    if (invitationActions.includes(action)) {
      targetRole = await getStaffRole(safeString(body.roleId, 60));
      if (!targetRole) return badRequest('Choose an active staff role.');
      await ensureCanAssign(actor, targetRole);
    }

    let target;
    let newlyCreated = false;
    try {
      target = isLifecycleByUid
        ? await adminAuth.getUser(requestedUid)
        : await adminAuth.getUserByEmail(emailInput);
    } catch (error) {
      if (error.code !== 'auth/user-not-found') throw error;
      if (action !== 'create-or-assign') {
        return badRequest('No Firebase employee account was found for this account.', 404);
      }
      assertStaffInvitationEmailConfigured();
      target = await adminAuth.createUser({
        email: emailInput,
        displayName: safeString(body.displayName, 100) || emailInput.split('@')[0],
        password: randomBytes(32).toString('base64url') + 'A1!',
        emailVerified: false,
        disabled: false,
      });
      newlyCreated = true;
    }

    const email = String(target.email || emailInput || '').toLowerCase();
    const targetClaims = target.customClaims || {};
    const ownerMarker = await db.collection('settings').doc('adminBootstrap').get();
    const ownerUid = ownerMarker.exists ? ownerMarker.data()?.uid : null;
    if (
      target.uid === ownerUid ||
      OWNER_EMAILS.has(email) ||
      ROOT_ROLES.has(targetClaims.role || '') ||
      targetClaims.role === 'admin'
    ) {
      throw statusError('The System Owner / Administrator account cannot be changed from Staff & Permissions.', 403);
    }
    if (target.uid === actor.uid) {
      throw statusError('You cannot change or revoke your own staff access from this page.', 403);
    }
    const profileRef = db.collection('users').doc(target.uid);
    const effectiveAction = action === 'toggle' ? (target.disabled ? 'resume' : 'suspend') : action;

    if (effectiveAction === 'suspend') {
      if (!['staff', 'staff_pending'].includes(targetClaims.role)) {
        return badRequest('Only an employee account can be suspended here.', 409);
      }
      await db.collection('staffAccess').doc(target.uid).set({
        active: false, status: 'suspended', validAfter: nextStaffValidAfter(),
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      await adminAuth.updateUser(target.uid, { disabled: true });
      await adminAuth.revokeRefreshTokens(target.uid);
      await profileRef.set({ staffStatus: 'suspended', updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      await recordAudit(actor, 'staff.suspended', target.uid, { email });
      return json(200, {
        ok: true,
        uid: target.uid,
        email,
        active: false,
        status: 'suspended',
        message: 'Employee access suspended. Existing refresh tokens have been revoked.',
      });
    }

    if (effectiveAction === 'resume') {
      if (targetClaims.role !== 'staff' || !target.emailVerified) {
        return badRequest('Only a verified, previously active staff account can be resumed. Reassign a role after verification if it was revoked.', 409);
      }
      const activeRole = await getStaffRole(String(targetClaims.staffRoleId || ''));
      if (!activeRole) return badRequest('The employee role is no longer active. Assign an active role first.', 409);
      await adminAuth.revokeRefreshTokens(target.uid);
      await adminAuth.updateUser(target.uid, { disabled: false });
      await db.collection('staffAccess').doc(target.uid).set({
        active: true, roleId: activeRole.id, validAfter: nextStaffValidAfter(),
        status: 'active', updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      await profileRef.set({ staffStatus: 'active', updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      await recordAudit(actor, 'staff.resumed', target.uid, { email, roleId: activeRole.id });
      return json(200, {
        ok: true,
        uid: target.uid,
        email,
        active: true,
        status: 'active',
        message: 'Employee account re-enabled. They must sign in again.',
      });
    }

    if (effectiveAction === 'revoke') {
      if (!['staff', 'staff_pending'].includes(targetClaims.role)) {
        return badRequest('Only an employee account can have staff access revoked here.', 409);
      }
      const nextClaims = { ...targetClaims, role: 'unassigned' };
      delete nextClaims.staffRoleId;
      await db.collection('staffAccess').doc(target.uid).set({
        active: false, roleId: null, validAfter: nextStaffValidAfter(),
        status: 'revoked', updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      await adminAuth.updateUser(target.uid, { disabled: true });
      await adminAuth.setCustomUserClaims(target.uid, nextClaims);
      try {
        await adminAuth.revokeRefreshTokens(target.uid);
        await adminAuth.updateUser(target.uid, { disabled: false });
      } catch (revokeError) {
        await profileRef.set({ staffStatus: 'suspended', role: 'unassigned', updatedAt: FieldValue.serverTimestamp() }, { merge: true }).catch(() => {});
        throw statusError('Staff permissions were removed, but the account remains disabled because its sessions could not be revoked. Use Enable sign-in after checking Firebase.', 503);
      }
      await profileRef.set({
        role: 'unassigned',
        staffStatus: 'revoked',
        staffRoleId: FieldValue.delete(),
        pendingStaffRoleId: FieldValue.delete(),
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      await recordAudit(actor, 'staff.revoked', target.uid, { email });
      return json(200, {
        ok: true,
        uid: target.uid,
        email,
        active: false,
        status: 'revoked',
        message: 'Staff permissions revoked. The account no longer has employee access.',
      });
    }

    if (!['create-or-assign', 'resend-verification', 'activate-role'].includes(effectiveAction)) {
      return badRequest('Choose a valid staff-access action.');
    }
    if (['agent', 'applicant'].includes(targetClaims.role || '')) {
      throw statusError('This email already belongs to an active agent or applicant account. Use a separate employee account.', 409);
    }
    if (target.disabled) throw statusError('This Firebase account is disabled. Resume it before changing its role.', 409);

    if (!target.emailVerified) {
      assertStaffInvitationEmailConfigured();
      const links = await setPendingStaffRole(target, targetRole, actor, newlyCreated);
      try {
        await sendStaffInvitationEmail({
          recipientEmail: target.email,
          recipientName: target.displayName || safeString(body.displayName, 100) || target.email,
          roleName: targetRole.name,
          verificationLink: links.verificationLink,
          passwordSetupLink: links.passwordSetupLink,
        });
      } catch (emailError) {
        await recordAudit(actor, 'staff.invitation-email-failed', target.uid, {
          email, roleId: targetRole.id, newAuthAccount: newlyCreated,
        });
        throw emailError;
      }
      await recordAudit(actor, 'staff.invited', target.uid, {
        email, roleId: targetRole.id, newAuthAccount: newlyCreated, emailSent: true,
      });
      return json(200, {
        ok: true,
        pendingVerification: true,
        invitationSent: true,
        newAuthAccount: newlyCreated,
        email,
        displayName: target.displayName || safeString(body.displayName, 100),
        roleId: targetRole.id,
        roleName: targetRole.name,
        message: newlyCreated
          ? 'Invitation email sent. The employee must set a password and verify their email before an administrator activates access.'
          : 'Verification email sent. The employee keeps their existing password and must verify their email before access is activated.',
      });
    }

    await writeStaffProfileAndClaims(target, targetRole, actor);
    await recordAudit(actor, 'staff.role-assigned', target.uid, { email, roleId: targetRole.id });
    return json(200, {
      ok: true,
      activated: true,
      email,
      roleId: targetRole.id,
      roleName: targetRole.name,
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
