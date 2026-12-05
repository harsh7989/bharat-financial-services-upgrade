import { randomUUID } from 'node:crypto';
import { adminAuth, db, FieldValue } from './shared/admin.mjs';
import { requireUser, errorStatus } from './shared/auth.mjs';
import { rateLimit } from './shared/rate-limit.mjs';
import { json, parseJson, safeString, badRequest, methodNotAllowed } from './shared/http.mjs';

export default async request => {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  try {
    const admin = await requireUser(request, ['admin']);
    await rateLimit(admin, 'admin-manage-agent', 20, 15 * 60 * 1000);

    const body = await parseJson(request);
    const uid = safeString(body?.uid, 128);
    const action = body?.action;
    const reason = safeString(body?.reason, 1000);
    if (!uid || /\s/.test(uid) || !['suspend', 'reactivate'].includes(action) || !reason) {
      return badRequest('A valid agent UID, action, and reason are required.');
    }
    if (uid === admin.uid) {
      return badRequest('You cannot suspend or reactivate your own account.', 403);
    }

    let targetAuth;
    try {
      targetAuth = await adminAuth.getUser(uid);
    } catch (error) {
      if (error.code === 'auth/user-not-found') return badRequest('Agent account was not found.', 404);
      throw error;
    }

    const targetRole = targetAuth.customClaims?.role || 'unassigned';
    if (targetRole === 'admin') {
      return badRequest('Administrator accounts cannot be suspended from this screen.', 403);
    }
    if (targetRole !== 'agent') {
      return badRequest('The selected account is not an agent.', 409);
    }

    const userRef = db.collection('users').doc(uid);
    const profileRef = db.collection('agentProfiles').doc(uid);
    const [userSnap, profileSnap] = await Promise.all([userRef.get(), profileRef.get()]);
    const userData = userSnap.exists ? userSnap.data() : {};
    const profile = profileSnap.exists ? profileSnap.data() : {};
    const agentType = profile.agentType || userData.agentType || targetAuth.customClaims?.agentType || 'csc';
    const agentId = profile.agentId || userData.agentId || targetAuth.customClaims?.agentId || null;
    const displayName = profile.displayName || userData.displayName || targetAuth.displayName || '';
    const email = profile.email || userData.email || targetAuth.email || '';

    if (action === 'suspend') {
      await adminAuth.updateUser(uid, { disabled: true });
      await adminAuth.revokeRefreshTokens(uid);
    } else {
      await adminAuth.updateUser(uid, { disabled: false });
    }

    const changedAt = FieldValue.serverTimestamp();
    const stateFields = action === 'suspend'
      ? {
          status: 'suspended',
          reason,
          suspendedAt: changedAt,
          suspendedByUid: admin.uid,
          updatedAt: changedAt,
        }
      : {
          status: 'active',
          reactivationReason: reason,
          reactivatedAt: changedAt,
          reactivatedByUid: admin.uid,
          reason: FieldValue.delete(),
          suspendedAt: FieldValue.delete(),
          suspendedByUid: FieldValue.delete(),
          updatedAt: changedAt,
        };

    const batch = db.batch();
    batch.set(userRef, { role: 'agent', ...stateFields }, { merge: true });
    batch.set(profileRef, {
      uid,
      agentType,
      ...(agentId ? { agentId } : {}),
      ...(displayName ? { displayName } : {}),
      ...(email ? { email } : {}),
      ...stateFields,
    }, { merge: true });

    const auditRef = db.collection('auditLogs').doc(randomUUID());
    batch.set(auditRef, {
      actorUid: admin.uid,
      actorEmail: admin.email || '',
      actorRole: admin.role,
      action: action === 'suspend' ? 'agent.suspended' : 'agent.reactivated',
      targetType: 'agent',
      targetId: uid,
      metadata: { reason, agentType },
      createdAt: changedAt,
    });
    await batch.commit();

    return json(200, {
      ok: true,
      uid,
      action,
      status: action === 'suspend' ? 'suspended' : 'active',
      disabled: action === 'suspend',
    });
  } catch (error) {
    console.error('admin-manage-agent', error);
    return json(errorStatus(error), { error: error.message || 'Could not update agent status.' });
  }
};
