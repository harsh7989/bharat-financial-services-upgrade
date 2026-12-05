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
    if (!uid || /\\s/.test(uid) || !['suspend', 'reactivate'].includes(action) || !reason) {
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

    const changedAt = FieldValue.serverTimestamp();
    const auditRef = db.collection('auditLogs').doc(randomUUID());
    const baseProfile = {
      uid,
      agentType,
      ...(agentId ? { agentId } : {}),
      ...(displayName ? { displayName } : {}),
      ...(email ? { email } : {}),
    };

    if (action === 'suspend') {
      // Persist the Firestore/API deny state first. This closes the direct-read window
      // even if Firebase Auth disabling or refresh-token revocation needs to be retried.
      const pendingFields = {
        status: 'suspended',
        reason,
        suspendedAt: changedAt,
        suspendedByUid: admin.uid,
        authEnforcementPending: true,
        reactivationPending: FieldValue.delete(),
        updatedAt: changedAt,
      };
      const markerBatch = db.batch();
      markerBatch.set(userRef, { role: 'agent', ...pendingFields }, { merge: true });
      markerBatch.set(profileRef, { ...baseProfile, ...pendingFields }, { merge: true });
      markerBatch.set(auditRef, {
        actorUid: admin.uid,
        actorEmail: admin.email || '',
        actorRole: admin.role,
        action: 'agent.suspended',
        targetType: 'agent',
        targetId: uid,
        metadata: { reason, agentType },
        createdAt: changedAt,
      });
      await markerBatch.commit();

      try {
        await adminAuth.updateUser(uid, { disabled: true });
        await adminAuth.revokeRefreshTokens(uid);
      } catch (authError) {
        console.error('admin-manage-agent auth suspension incomplete', authError);
        return json(503, {
          error: 'Firestore and protected API access are blocked, but Firebase sign-in disablement or token revocation is incomplete. Retry suspension from the Agents page.',
          uid,
          status: 'suspended',
          pendingAction: 'suspend',
        });
      }

      const finalBatch = db.batch();
      finalBatch.set(userRef, { authEnforcementPending: false, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      finalBatch.set(profileRef, { authEnforcementPending: false, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      await finalBatch.commit();

      return json(200, { ok: true, uid, action, status: 'suspended', disabled: true });
    }

    // Keep Firestore status suspended until Auth has been enabled and the final
    // profile batch succeeds. Protected APIs and Firestore reads stay blocked meanwhile.
    const markerBatch = db.batch();
    markerBatch.set(userRef, {
      role: 'agent',
      status: 'suspended',
      reactivationPending: true,
      authEnforcementPending: FieldValue.delete(),
      updatedAt: changedAt,
    }, { merge: true });
    markerBatch.set(profileRef, {
      ...baseProfile,
      status: 'suspended',
      reactivationPending: true,
      authEnforcementPending: FieldValue.delete(),
      updatedAt: changedAt,
    }, { merge: true });
    markerBatch.set(auditRef, {
      actorUid: admin.uid,
      actorEmail: admin.email || '',
      actorRole: admin.role,
      action: 'agent.reactivated',
      targetType: 'agent',
      targetId: uid,
      metadata: { reason, agentType },
      createdAt: changedAt,
    });
    await markerBatch.commit();

    try {
      await adminAuth.updateUser(uid, { disabled: false });
    } catch (authError) {
      console.error('admin-manage-agent auth reactivation incomplete', authError);
      return json(503, {
        error: 'The agent remains suspended because Firebase Auth could not be re-enabled. Retry reactivation from the Agents page.',
        uid,
        status: 'suspended',
        pendingAction: 'reactivate',
      });
    }

    const activeFields = {
      status: 'active',
      reactivationReason: reason,
      reactivatedAt: FieldValue.serverTimestamp(),
      reactivatedByUid: admin.uid,
      reason: FieldValue.delete(),
      suspendedAt: FieldValue.delete(),
      suspendedByUid: FieldValue.delete(),
      reactivationPending: FieldValue.delete(),
      authEnforcementPending: FieldValue.delete(),
      updatedAt: FieldValue.serverTimestamp(),
    };
    const finalBatch = db.batch();
    finalBatch.set(userRef, activeFields, { merge: true });
    finalBatch.set(profileRef, { ...baseProfile, ...activeFields }, { merge: true });
    await finalBatch.commit();

    return json(200, { ok: true, uid, action, status: 'active', disabled: false });
  } catch (error) {
    console.error('admin-manage-agent', error);
    return json(errorStatus(error), { error: error.message || 'Could not update agent status.' });
  }
};
