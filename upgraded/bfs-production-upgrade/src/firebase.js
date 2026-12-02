import { initializeApp } from 'firebase/app';
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut,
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
  return onAuthStateChanged(auth, async firebaseUser => {
    if (!firebaseUser) { callback(null); return; }
    try {
      const token = await firebaseUser.getIdTokenResult(true);
      const rawRole = token.claims.role || 'unassigned';
      const profileSnap = await getDoc(doc(db, 'users', firebaseUser.uid));
      const profile = profileSnap.exists() ? profileSnap.data() : {};
      const role = rawRole === 'admin' ? 'admin' : rawRole === 'agent' ? (token.claims.agentType || profile.agentType || 'csc') : rawRole;
      callback({
        uid: firebaseUser.uid, email: firebaseUser.email || '', username: firebaseUser.email || '',
        name: profile.displayName || firebaseUser.displayName || firebaseUser.email || 'User',
        role, rawRole, agentId: token.claims.agentId || profile.agentId || null,
        label: rawRole === 'admin' ? 'Main Admin' : rawRole === 'agent' ? (role === 'sales' ? 'Sales Agent' : 'CSC Agent') : 'Applicant',
        emailVerified: firebaseUser.emailVerified,
      });
    } catch (error) { onError(error); callback(null); }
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
  return { ...data, id: data.id || snap.id, date: toMillis(data.date || data.createdAt) };
}

export function subscribeLeads(user, onData, onError) {
  if (!db || !user?.uid) return () => {};
  const ref = collection(db, 'leads');
  const q = user.rawRole === 'admin' ? query(ref) : query(ref, where('ownerUid', '==', user.uid));
  return onSnapshot(q, snapshot => onData(snapshot.docs.map(normaliseLead)), onError);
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
  console.log(`[API] ${functionName}: Firebase token present =`, Boolean(token));
  const qs = queryParams ? `?${new URLSearchParams(queryParams).toString()}` : '';
  const endpoint = new URL(`/.netlify/functions/${functionName}${qs}`, window.location.href).href;
  let response;
  try {
    response = await fetch(endpoint, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch (error) {
    throw new Error(`Network failure calling ${functionName}. URL: ${endpoint}. Origin: ${window.location.origin}. ${error?.name || 'Error'}: ${error?.message || 'Unknown network error'}`);
  }
  console.log(`[API] ${functionName}: HTTP`, response.status);
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `Request failed (${response.status}).`);
  return payload;
}

export const writeLead = (lead) => apiRequest('create-lead', { method:'POST', body:lead });
export const patchLead = (leadId, patch) => apiRequest('update-lead', { method:'PATCH', body:{ leadId, ...patch } });

export async function resendVerificationEmail() {
  if (!auth?.currentUser) throw new Error('Please sign in again.');
  await sendEmailVerification(auth.currentUser);
}
