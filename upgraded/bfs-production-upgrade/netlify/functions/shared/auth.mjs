import { adminAuth, db } from './admin.mjs';
import { originAllowed } from './http.mjs';

export async function requireUser(request, allowedRoles = []) {
  if (!originAllowed(request)) throw Object.assign(new Error('Request origin is not allowed.'), { status: 403 });
  const header = request.headers.get('authorization') || '';
  const match = header.match(/^Bearer\\s+(.+)$/i);
  if (!match) throw Object.assign(new Error('Sign in is required.'), { status: 401 });
  let decoded;
  // checkRevoked=true rejects revoked sessions and disabled accounts for every protected API function.
  try { decoded = await adminAuth.verifyIdToken(match[1], true); }
  catch { throw Object.assign(new Error('Your session is invalid or expired. Please sign in again.'), { status: 401 }); }
  const role = decoded.role || 'unassigned';
  if (allowedRoles.length && !allowedRoles.includes(role)) {
    throw Object.assign(new Error('You do not have permission to perform this action.'), { status: 403 });
  }
  // Also enforce the profile status so every API is blocked as soon as suspension is recorded,
  // including during Auth disable/revocation retries and after a client retains an older ID token.
  if (role === 'agent') {
    const profileSnap = await db.collection('agentProfiles').doc(decoded.uid).get();
    if (profileSnap.exists && profileSnap.data()?.status === 'suspended') {
      throw Object.assign(new Error('This account has been suspended. Contact Bharat Financial Services.'), { status: 403 });
    }
  }
  return { uid: decoded.uid, email: decoded.email || '', role, claims: decoded };
}

export async function getLeadForUser(user, leadId) {
  if (!/^BFS-[A-Z0-9-]{4,45}$/.test(String(leadId || ''))) {
    throw Object.assign(new Error('Invalid lead ID.'), { status: 400 });
  }
  const ref = db.collection('leads').doc(leadId);
  const snap = await ref.get();
  if (!snap.exists) throw Object.assign(new Error('Lead not found.'), { status: 404 });
  const lead = snap.data();
  if (user.role !== 'admin' && lead.ownerUid !== user.uid) {
    throw Object.assign(new Error('You do not have access to this customer lead.'), { status: 403 });
  }
  return { ref, lead: { ...lead, id: leadId } };
}

export function errorStatus(error) {
  return Number.isInteger(error?.status) ? error.status : 500;
}
