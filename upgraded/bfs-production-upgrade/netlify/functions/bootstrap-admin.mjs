import { adminAuth, db, FieldValue } from './shared/admin.mjs';
import { rateLimit } from './shared/rate-limit.mjs';
import { originAllowed, json, methodNotAllowed } from './shared/http.mjs';
import { audit } from './shared/audit.mjs';

const BOOTSTRAP_MARKER = db.collection('settings').doc('adminBootstrap');
// This is the existing primary owner mailbox established for the BFS workspace.
// It is deliberately fixed in server code so the initial-admin recovery path
// does not depend on a manually added Netlify environment variable.
const PRIMARY_ADMIN_EMAIL = String(process.env.PRIMARY_ADMIN_EMAIL || 'harsh.sharma@bharatfinance.capital').trim().toLowerCase();

function isValidEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function authError(message, status = 401) {
  return Object.assign(new Error(message), { status });
}

async function signedInUser(request) {
  const header = request.headers.get('authorization') || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) throw authError('Sign in to the primary administrator account first.');

  let decoded;
  try {
    decoded = await adminAuth.verifyIdToken(match[1], true);
  } catch {
    throw authError('Your Firebase session is invalid or expired. Sign in again.');
  }

  const identityEmail = String(decoded.email || '').trim().toLowerCase();
  if (!decoded.uid || !isValidEmail(identityEmail)) {
    throw authError('The signed-in Firebase account does not have a valid email identity.');
  }

  const user = await adminAuth.getUser(decoded.uid);
  const recordEmail = String(user.email || '').trim().toLowerCase();
  if (recordEmail !== identityEmail) {
    throw authError('The signed-in Firebase identity no longer matches the current Firebase user record. Sign in again.', 403);
  }
  return { decoded, user, isPrimaryAdmin: identityEmail === PRIMARY_ADMIN_EMAIL };
}

async function statusFor(user, isPrimaryAdmin) {
  // A non-primary account must receive a normal non-bootstrap status instead
  // of an authorization error. This allows genuine applicants to continue to
  // their applicant portal and lets unassigned users see the correct gate.
  if (!isPrimaryAdmin) {
    return json(200, { configured: true, isBootstrapEmail: false });
  }
  const markerSnap = await BOOTSTRAP_MARKER.get();
  const marker = markerSnap.exists ? markerSnap.data() : null;
  const locked = Boolean(marker?.uid && marker.uid !== user.uid);
  const alreadyAdmin = user.customClaims?.role === 'admin';
  const emailVerified = Boolean(user.emailVerified); // Use Firebase Admin's current user record, not a cached ID-token claim.
  const disabled = Boolean(user.disabled);
  const ownerMarkerReady = marker?.uid === user.uid;
  // Older installations could assign the fixed owner's admin claim before
  // the one-time marker existed. Offer a narrowly scoped repair path for that
  // exact, verified, enabled owner rather than trapping it behind the marker.
  const needsMarkerRepair = alreadyAdmin && !ownerMarkerReady && !locked && emailVerified && !disabled;

  return json(200, {
    configured: true,
    isBootstrapEmail: true,
    emailVerified,
    disabled,
    alreadyAdmin,
    locked,
    ownerMarkerReady,
    needsMarkerRepair,
    canBootstrap: !disabled && emailVerified && !locked && (!alreadyAdmin || needsMarkerRepair),
    message: disabled
      ? 'This Firebase account is disabled. Ask the project owner to review it.'
      : locked
        ? 'Initial administrator setup has already been claimed by a different account.'
        : !emailVerified
          ? 'Verify this email address before activating administrator access.'
          : needsMarkerRepair
            ? 'An existing administrator claim was found, but its System Owner marker is missing. Restore administrator access to repair the marker.'
            : alreadyAdmin && ownerMarkerReady
              ? 'Administrator permissions and the System Owner marker are already configured.'
              : 'This verified account is eligible for initial administrator activation.',
  });
}

async function reserveBootstrap(user) {
  await db.runTransaction(async transaction => {
    const markerSnap = await transaction.get(BOOTSTRAP_MARKER);
    const existingUid = markerSnap.exists ? markerSnap.data()?.uid : null;
    if (existingUid && existingUid !== user.uid) {
      throw authError('Initial administrator setup has already been claimed by a different account.', 409);
    }
    if (existingUid === user.uid) return;

    // Create the marker for first-time setup, or repair a legacy/partial
    // marker only after grantBootstrapAdmin has verified the fixed owner.
    transaction.set(BOOTSTRAP_MARKER, {
      uid: user.uid,
      email: PRIMARY_ADMIN_EMAIL,
      createdAt: FieldValue.serverTimestamp(),
      source: markerSnap.exists ? 'legacy-owner-marker-repair' : 'fixed-primary-email-bootstrap',
    }, { merge: true });
  });
}

async function grantBootstrapAdmin(user, actorEmail) {
  if (user.disabled) throw authError('This Firebase account is disabled. Enable it before continuing.', 403);
  if (!user.emailVerified) throw authError('Verify this email address before activating administrator access.', 403);
  if (String(user.email || '').trim().toLowerCase() !== PRIMARY_ADMIN_EMAIL) {
    throw authError('This Firebase account is not the primary administrator.', 403);
  }

  await reserveBootstrap(user);

  const previousClaims = user.customClaims || {};
  const nextClaims = { ...previousClaims, role: 'admin' };
  delete nextClaims.agentType;
  delete nextClaims.agentId;

  const profileRef = db.collection('users').doc(user.uid);
  const profileSnapshot = await profileRef.get();
  const previousProfile = profileSnapshot.exists ? profileSnapshot.data() : null;

  // Profile metadata is persisted before the privileged custom claim is issued.
  // Firestore role fields do not grant access; Firebase custom claims remain
  // authoritative for protected routes and server functions.
  await profileRef.set({
    email: user.email || '',
    displayName: user.displayName || user.email || 'Administrator',
    role: 'admin',
    agentType: FieldValue.delete(),
    agentId: FieldValue.delete(),
    adminBootstrapAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  }, { merge: true });

  try {
    await adminAuth.setCustomUserClaims(user.uid, nextClaims);
  } catch (error) {
    try {
      const fields = ['email','displayName','role','agentType','agentId','adminBootstrapAt','updatedAt'];
      if (previousProfile) {
        const rollbackProfile = Object.fromEntries(fields.map(field => [
          field,
          Object.prototype.hasOwnProperty.call(previousProfile, field)
            ? previousProfile[field]
            : FieldValue.delete(),
        ]));
        await profileRef.set(rollbackProfile, { merge: true });
      } else {
        await profileRef.delete();
      }
    } catch (rollbackError) {
      console.error('bootstrap-admin profile rollback failed', rollbackError);
    }
    throw error;
  }

  try {
    await audit(
      { uid: user.uid, email: actorEmail || user.email || '', role: 'bootstrap' },
      'admin.bootstrap.completed',
      'firebaseUser',
      user.uid,
      { email: user.email || '' }
    );
  } catch (error) {
    console.error('bootstrap-admin audit write failed', error);
  }

  return json(200, {
    success: true,
    email: user.email,
    role: 'admin',
    message: 'Administrator access activated. Refreshing your secure session now.',
  });
}

export default async request => {
  if (!originAllowed(request)) return json(403, { error: 'Request origin is not allowed.' });
  if (!['GET', 'POST'].includes(request.method)) return methodNotAllowed('GET, POST');

  try {
    const { decoded, user, isPrimaryAdmin } = await signedInUser(request);
    if (user.disabled) return json(403, { error: 'This Firebase account is disabled.' });

    if (request.method === 'GET') return await statusFor(user, isPrimaryAdmin);
    if (!isPrimaryAdmin) {
      return json(403, { error: 'This account is not permitted to activate the primary administrator role.' });
    }

    await rateLimit(
      { uid: user.uid, email: user.email || PRIMARY_ADMIN_EMAIL, role: decoded.role || 'unassigned' },
      'bootstrap-primary-admin',
      5,
      60 * 60 * 1000
    );

    if (!user.emailVerified) {
      return json(403, { error: 'Verify this email address before activating administrator access.' });
    }

    return await grantBootstrapAdmin(user, PRIMARY_ADMIN_EMAIL);
  } catch (error) {
    console.error('bootstrap-admin', error);
    return json(Number.isInteger(error?.status) ? error.status : 500, {
      error: error.message || 'Administrator setup failed.',
    });
  }
};
