import { initializeApp } from 'firebase/app';
import { staffAuthTimeIsFresh } from '../netlify/functions/shared/staff-session.mjs';
import { withEffectiveStaffPermissions } from '../netlify/functions/shared/staff-role-permissions.mjs';
import { isAgentSuspended } from '../netlify/functions/shared/agent-access.mjs';
import {
  getAuth, onIdTokenChanged, signInWithEmailAndPassword, signOut,
  createUserWithEmailAndPassword, sendEmailVerification, updateProfile,
} from 'firebase/auth';
import {
  getFirestore, collection, doc, getDoc, onSnapshot, query, where, updateDoc,
  serverTimestamp,
} from 'firebase/firestore';

const config = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

export const firebaseEnabled = Object.values(config).every(Boolean);
if (!firebaseEnabled) console.error('Firebase client configuration is incomplete. Set all VITE_FIREBASE_* variables.');
const app = firebaseEnabled ? initializeApp(config) : null;
export const auth = app ? getAuth(app) : null;
export const db = app ? getFirestore(app) : null;

export function watchAuth(callback, onError = console.error) {
  if (!auth) { callback(null); return () => {}; }
  let revision = 0;
  return onIdTokenChanged(auth, async firebaseUser => {
    const currentRevision = ++revision;
    if (!firebaseUser) { callback(null); return; }
    try {
      // Never force-refresh inside onIdTokenChanged. A forced refresh can
      // trigger this listener again; callers refresh claims explicitly.
      const token = await firebaseUser.getIdTokenResult();
      let rawRole = typeof token.claims.role === 'string' ? token.claims.role : 'unassigned';
      let accessIssue = null;
      if (rawRole === 'admin') {
        try {
          const ownerStatus = await apiRequest('bootstrap-admin');
          if (!ownerStatus.isBootstrapEmail || !ownerStatus.alreadyAdmin || ownerStatus.locked || !ownerStatus.emailVerified || !ownerStatus.ownerMarkerReady) {
            // A legacy admin claim without the one-time owner marker must pass
            // through AccountAccessGate so the fixed primary owner can repair it.
            rawRole = 'unassigned';
            accessIssue = ownerStatus.needsMarkerRepair ? 'owner_marker_repair' : 'sign_in_again';
          }
        } catch {
          rawRole = 'unassigned';
          accessIssue = 'suspended';
        }
      }
      const profileSnap = await getDoc(doc(db, 'users', firebaseUser.uid));
      const profile = profileSnap.exists() ? profileSnap.data() : {};
      if (rawRole === 'agent') {
        const agentProfileSnap = await getDoc(doc(db, 'agentProfiles', firebaseUser.uid));
        const agentProfile = agentProfileSnap.exists() ? agentProfileSnap.data() : null;
        if (isAgentSuspended({ userProfile: profile, agentProfile })) {
          rawRole = 'unassigned';
          accessIssue = 'agent_suspended';
        }
      }

      let staffRole = null;
      if (rawRole === 'staff' && typeof token.claims.staffRoleId === 'string') {
        const accessSnap = await getDoc(doc(db, 'staffAccess', firebaseUser.uid));
        const access = accessSnap.exists() ? accessSnap.data() : null;
        const accessIsCurrent = access?.active === true &&
          access.roleId === token.claims.staffRoleId &&
          staffAuthTimeIsFresh(token.claims.auth_time, access.validAfter);
        if (accessIsCurrent) {
          const roleSnap = await getDoc(doc(db, 'staffRoles', token.claims.staffRoleId));
          if (roleSnap.exists() && roleSnap.data().active === true) {
            staffRole = withEffectiveStaffPermissions({ id: roleSnap.id, ...roleSnap.data() });
          } else {
            rawRole = 'unassigned';
          }
        } else {
          // User-level access records invalidate stale sessions immediately.
          accessIssue = access?.active === true && access.roleId === token.claims.staffRoleId
            ? 'sign_in_again'
            : 'suspended';
          rawRole = 'unassigned';
        }
      } else if (rawRole === 'staff') {
        rawRole = 'unassigned';
      }

      // Custom claims are authoritative. Firestore supplies descriptive role
      // metadata and the permissions used to render UI; backend checks enforce
      // the same permissions independently on every request.
      const role = rawRole === 'admin' ? 'admin' : rawRole === 'agent'
        ? (token.claims.agentType || profile.agentType || 'csc')
        : rawRole === 'staff' ? 'staff' : rawRole;
      const permissions = rawRole === 'admin'
        ? ['*']
        : staffRole
          ? Object.keys(staffRole.permissions || {}).filter(key => staffRole.permissions[key] === true)
          : [];
      if (currentRevision !== revision || auth.currentUser?.uid !== firebaseUser.uid) return;
      callback({
        uid: firebaseUser.uid, email: firebaseUser.email || '', username: firebaseUser.email || '',
        name: profile.displayName || firebaseUser.displayName || firebaseUser.email || 'User',
        role, rawRole, agentId: token.claims.agentId || profile.agentId || null,
        staffRoleId: staffRole?.id || null,
        staffRole,
        permissions,
        agentTypeScope: staffRole?.agentTypeScope || 'all',
        leadScope: staffRole?.leadScope || 'assigned',
        label: rawRole === 'admin' ? 'System Owner'
          : rawRole === 'staff' ? (staffRole?.name || 'BFS Staff')
            : rawRole === 'agent' ? (role === 'sales' ? 'Banking Sales Representative' : 'Digital Seva Partner (CSC VLE)')
              : rawRole === 'applicant' ? 'Applicant' : 'Account not assigned',
        emailVerified: firebaseUser.emailVerified,
        accessIssue,
      });
    } catch (error) {
      if (currentRevision === revision) {
        const reportedError = rawRole === 'staff' && error?.code === 'permission-denied'
          ? Object.assign(new Error('Firestore denied a staff-access lookup. Confirm that the staffAccess/staffRoles rules are deployed and that the active role and sign-in session are current, then sign out and sign in again.'), { code: error.code })
          : error;
        onError(reportedError);
        callback(null);
      }
    }
  }, onError);
}
export async function loginWithEmail(email, password) {
  if (!auth) throw new Error('Firebase is not configured.');
  const result = await signInWithEmailAndPassword(auth, email.trim().toLowerCase(), password);
  await result.user.getIdToken(true);
  return result.user;
}
export async function logoutUser() { if (auth) await signOut(auth); }
export async function registerEmailAccount(email, password, fullName) {
  if (!auth) throw new Error('Firebase is not configured.');
  const result = await createUserWithEmailAndPassword(auth, email.trim().toLowerCase(), password);
  await updateProfile(result.user, { displayName: fullName.trim() });
  await sendEmailVerification(result.user);
  return result.user;
}
export async function refreshCurrentUser() {
  if (!auth?.currentUser) return null;
  await auth.currentUser.reload();
  await auth.currentUser.getIdToken(true);
  return auth.currentUser;
}
export async function currentIdToken() {
  if (!auth?.currentUser) throw new Error('Please sign in again.');
  return auth.currentUser.getIdToken();
}

function toMillis(value) {
  if (typeof value === 'number') return value;
  if (value?.toMillis) return value.toMillis();
  return Date.now();
}
function normaliseLead(snap) {
  const data = snap.data();
  delete data.internal;
  return { ...data, id: data.id || snap.id, date: toMillis(data.date || data.createdAt) };
}

export function subscribeLeads(user, onData, onError) {
  if (!db || !user?.uid) return () => {};
  const ref = collection(db, 'leads');

  if (user.rawRole === 'staff') {
    if (!user.permissions?.includes('leads.read_all') && !user.permissions?.includes('leads.read_assigned')) {
      return () => {};
    }
    // Staff lead reads go through the authenticated server endpoint. The
    // endpoint validates the live staff access record, role permission,
    // assignment/ownership and programme scope before returning any lead.
    // This avoids client Firestore query/rules mismatches and keeps the rules
    // themselves closed. Refresh periodically so assignments remain current.
    let active = true;
    let inFlight = false;
    let refreshTimer = null;
    const refresh = async () => {
      if (!active || inFlight) return;
      inFlight = true;
      try {
        const result = await apiRequest('list-workspace-leads');
        if (active) onData(Array.isArray(result.leads) ? result.leads : []);
      } catch (error) {
        if (active) {
          onError(error);
          if (error.status === 401 || error.status === 403) {
            active = false;
            if (refreshTimer) clearInterval(refreshTimer);
          }
        }
      } finally {
        inFlight = false;
      }
    };
    refreshTimer = setInterval(refresh, 15000);
    void refresh();
    return () => {
      active = false;
      clearInterval(refreshTimer);
    };
  }

  const userLeadsQuery = user.rawRole === 'admin'
    ? query(ref)
    : query(ref, where('ownerUid', '==', user.uid));

  // Ignore local-cache results until the server has confirmed this exact
  // user's current query. Cached data from another account is never rendered.
  return onSnapshot(userLeadsQuery, { includeMetadataChanges: true }, snapshot => {
    if (snapshot.metadata.fromCache) return;
    onData(snapshot.docs.map(normaliseLead));
  }, onError);
}
export function subscribeNotifications(user, onData, onError) {
  if (!db || !user?.uid) return () => {};
  const ref = collection(db, 'notifications');
  const q = user.rawRole === 'admin' ? query(ref, where('recipientRole', '==', 'admin')) : query(ref, where('recipientUid', '==', user.uid));
  return onSnapshot(q, snapshot => onData(snapshot.docs.map(s => ({ id:s.id, ...s.data(), date:toMillis(s.data().createdAt) })).sort((a,b)=>b.date-a.date)), onError);
}
export async function markNotificationRead(id) {
  if (!db) return;
  await updateDoc(doc(db, 'notifications', id), { read: true, readAt: serverTimestamp() });
}

export async function publicApiRequest(functionName, { method = 'GET', query: queryParams } = {}) {
  const qs = queryParams ? `?${new URLSearchParams(queryParams).toString()}` : '';
  const response = await fetch(`/.netlify/functions/${functionName}${qs}`, { method, headers: { accept: 'application/json' } });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `Request failed (${response.status}).`);
  return payload;
}

export async function apiRequest(functionName, { method = 'GET', body, query: queryParams } = {}) {
  const token = await currentIdToken();
  const qs = queryParams ? `?${new URLSearchParams(queryParams).toString()}` : '';
  const response = await fetch(`/.netlify/functions/${functionName}${qs}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw Object.assign(new Error(payload.error || `Request failed (${response.status}).`), {
      status: response.status,
      ...(typeof payload.code === 'string' ? { code: payload.code } : {}),
    });
  }
  return payload;
}
export const writeLead = (lead) => apiRequest('create-lead', { method:'POST', body:lead });
export const patchLead = (leadId, patch) => apiRequest('update-lead', { method:'PATCH', body:{ leadId, ...patch } });

export async function resendVerificationEmail() {
  if (!auth?.currentUser) throw new Error('Please sign in again.');
  await sendEmailVerification(auth.currentUser);
}
