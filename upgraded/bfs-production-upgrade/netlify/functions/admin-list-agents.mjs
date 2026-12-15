import { adminAuth, db } from './shared/admin.mjs';
import { requireUser, errorStatus } from './shared/auth.mjs';
import { json, methodNotAllowed } from './shared/http.mjs';
import { rateLimit } from './shared/rate-limit.mjs';

const chunksOf = (items, size) => {
  const chunks = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
};

export default async request => {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  try {
    const admin = await requireUser(request, ['admin']);
    await rateLimit(admin, 'admin-list-agents', 30, 15 * 60 * 1000);

    const usersSnap = await db.collection('users')
      .where('role', '==', 'agent')
      .limit(200)
      .get();
    const userDocs = usersSnap.docs;

    const [profileSnaps, authResults] = await Promise.all([
      userDocs.length
        ? db.getAll(...userDocs.map(doc => db.collection('agentProfiles').doc(doc.id)))
        : Promise.resolve([]),
      Promise.all(chunksOf(userDocs.map(doc => doc.id), 100).map(uids =>
        adminAuth.getUsers(uids.map(uid => ({ uid })))
      )),
    ]);

    const profilesByUid = new Map(
      profileSnaps.filter(snap => snap.exists).map(snap => [snap.id, snap.data()])
    );
    const authByUid = new Map(
      authResults.flatMap(result => result.users.map(user => [user.uid, user]))
    );

    const items = userDocs.map(userDoc => {
      const userData = userDoc.data();
      const profile = profilesByUid.get(userDoc.id) || {};
      const authUser = authByUid.get(userDoc.id);
      const pendingAction = profile.reactivationPending === true
        ? 'reactivate'
        : profile.authEnforcementPending === true
          ? 'suspend'
          : null;
      const status = pendingAction || !authUser || authUser.disabled === true
        || userData.status === 'suspended' || profile.status === 'suspended'
        ? 'suspended' : 'active';

      return {
        uid: userDoc.id,
        name: profile.displayName || profile.name || userData.displayName || userData.name || authUser?.displayName || userData.email || authUser?.email || 'Agent',
        email: profile.email || userData.email || authUser?.email || '',
        agentType: profile.agentType || userData.agentType || authUser?.customClaims?.agentType || 'csc',
        agentId: profile.agentId || userData.agentId || authUser?.customClaims?.agentId || null,
        status,
        pendingAction,
        authDisabled: authUser ? authUser.disabled === true : null,
        authAccountMissing: !authUser,
      };
    });

    items.sort((a, b) => a.name.localeCompare(b.name));
    return json(200, { items });
  } catch (error) {
    console.error('admin-list-agents', error);
    return json(errorStatus(error), { error: error.message || 'Could not load agents.' });
  }
};
