import { timingSafeEqual } from 'node:crypto';
import { adminAuth, db, FieldValue } from './shared/admin.mjs';
import { originAllowed, json, methodNotAllowed } from './shared/http.mjs';
import { audit } from './shared/audit.mjs';

const BOOTSTRAP_MARKER = db.collection('settings').doc('adminBootstrap');

function bootstrapEmail() {
  return String(process.env.ADMIN_BOOTSTRAP_EMAIL || '').trim().toLowerCase();
}

function isValidEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function authError(message, status = 401) {
  return Object.assign(new Error(message), { status });
}

async function signedInUser(request) {
  const header = request.headers.get('authorization') || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) throw authError('Sign in to the configured administrator account first.');

  let decoded;
  try {
    decoded = await adminAuth.verifyIdToken(match[1], true);
  } catch {
    throw authError('Your Firebase session is invalid or expired. Sign in again.');
  }

  if (!decoded.uid || !decoded.email) throw authError('The signed-in Firebase account does not have a verified email identity.', 403);
  return { decoded, user: await adminAuth.getUser(decoded.uid) };
}

async function statusFor(request) {
  const { decoded, user } = await signedInUser(request);
  const allowedEmail = bootstrapEmail();
  const configured = isValidEmail(allowedEmail);
  const isBootstrapEmail = configured &&
    String(decoded.email || '').trim().toLowerCase() === allowedEmail &&
    String(user.email || '').trim().toLowerCase() === allowedEmail;

  if (!configured || !isBootstrapEmail) {
    return json(200, {
      configured,
      isBootstrapEmail: false,
      canBootstrap: false,
      alreadyAdmin: decoded.role === 'admin' || user.customClaims?.role === 'admin',
    });
  }

  const markerSnap = await BOOTSTRAP_MARKER.get();
  const marker = markerSnap.exists ? markerSnap.data() : null;
  const locked = Boolean(marker?.uid && marker.uid !== user.uid);
  const alreadyAdmin = user.customClaims?.role === 'admin';
  const emailVerified = Boolean(user.emailVerified && decoded.email_verified);
  const disabled = Boolean(user.disabled);

  return json(200, {
    configured: true,
    isBootstrapEmail: true,
    emailVerified,
    disabled,
    alreadyAdmin,
    locked,
    canBootstrap: !disabled && emailVerified && !locked && !alreadyAdmin,
    message: disabled
      ? 'This Firebase account is disabled. Ask an administrator to review it.'
      : locked
        ? 'Initial administrator setup has already been claimed by a different account.'
        : !emailVerified
          ? 'Verify this email address before activating administrator access.'
          : alreadyAdmin
            ? 'Administrator permissions are already assigned to this account.'
            : 'This verified account is eligible for initial administrator activation.',
  });
}

async function verifyLegacySecret(request) {
  const expected = process.env.ADMIN_BOOTSTRAP_SECRET || '';
  const supplied = request.headers.get('x-bootstrap-secret') || '';
  if (!expected || !supplied) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(supplied);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function reserveBootstrap(user) {
  await db.runTransaction(async transaction => {
    const markerSnap = await transaction.get(BOOTSTRAP_MARKER);
    if (markerSnap.exists) {
      const existingUid = markerSnap.data()?.uid;
      if (existingUid && existingUid !== user.uid) {
        throw authError('Initial administrator setup has already been claimed by a different account.', 409);
      }
      return;
    }
    transaction.set(BOOTSTRAP_MARKER, {
      uid: user.uid,
      email: user.email,
      createdAt: FieldValue.serverTimestamp(),
      source: 'verified-email-bootstrap',
    });
  });
}

async function grantBootstrapAdmin(user, actorEmail) {
  if (user.disabled) throw authError('This Firebase account is disabled. Enable it before continuing.', 403);
  if (!user.emailVerified) throw authError('Verify this email address before activating administrator access.', 403);

  await reserveBootstrap(user);

  const previousClaims = user.customClaims || {};
  const nextClaims = { ...previousClaims, role: 'admin' };
  delete nextClaims.agentType;
  delete nextClaims.agentId;

  await adminAuth.setCustomUserClaims(user.uid, nextClaims);
  try {
    await db.collection('users').doc(user.uid).set({
      email: user.email || '',
      displayName: user.displayName || user.email || 'Administrator',
      role: 'admin',
      agentType: FieldValue.delete(),
      agentId: FieldValue.delete(),
      adminBootstrapAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
  } catch (error) {
    // Restore the previous claims if profile synchronization fails. The
    // bootstrap marker remains owned by this UID so the same account can retry.
    try { await adminAuth.setCustomUserClaims(user.uid, previousClaims); }
    catch (rollbackError) { console.error('bootstrap-admin claim rollback failed', rollbackError); }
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
    const allowedEmail = bootstrapEmail();
    if (!isValidEmail(allowedEmail)) {
      if (request.method === 'GET') {
        // Do not expose configuration values. The UI will show a clear setup
        // message rather than incorrectly treating this account as an agent.
        const { user } = await signedInUser(request);
        return json(200, { configured: false, isBootstrapEmail: false, canBootstrap: false, alreadyAdmin: user.customClaims?.role === 'admin' });
      }
      return json(503, { error: 'Initial administrator setup is not configured. Set ADMIN_BOOTSTRAP_EMAIL in the Netlify function environment.' });
    }

    if (request.method === 'GET') return await statusFor(request);

    let targetUser;
    let actorEmail = '';
    const authHeader = request.headers.get('authorization') || '';
    if (/^Bearer\s+/i.test(authHeader)) {
      const { decoded, user } = await signedInUser(request);
      const identityEmail = String(decoded.email || '').trim().toLowerCase();
      if (identityEmail !== allowedEmail || String(user.email || '').trim().toLowerCase() !== allowedEmail) {
        return json(403, { error: 'This account is not configured as the initial administrator.' });
      }
      if (!decoded.email_verified || !user.emailVerified) {
        return json(403, { error: 'Verify this email address before activating administrator access.' });
      }
      targetUser = user;
      actorEmail = identityEmail;
    } else {
      // Backwards compatibility for the pre-existing, server-secret bootstrap
      // path. The secret is never exposed to the browser.
      if (!await verifyLegacySecret(request)) return json(401, { error: 'Unauthorized.' });
      targetUser = await adminAuth.getUserByEmail(allowedEmail);
      actorEmail = allowedEmail;
    }

    return await grantBootstrapAdmin(targetUser, actorEmail);
  } catch (error) {
    console.error('bootstrap-admin', error);
    return json(Number.isInteger(error?.status) ? error.status : 500, {
      error: error.message || 'Administrator setup failed.',
    });
  }
};
