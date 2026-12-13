import { adminAuth, db, FieldValue } from './shared/admin.mjs';
import { requireUser, errorStatus } from './shared/auth.mjs';
import { rateLimit } from './shared/rate-limit.mjs';
import { audit } from './shared/audit.mjs';
import { json, parseJson, safeString, badRequest, methodNotAllowed } from './shared/http.mjs';

// This provisioning endpoint is intentionally restricted to the exact existing
// BFS administrator accounts approved by the project owner. It cannot create
// users, change passwords, or promote arbitrary email addresses.
const ALLOWED_ADMINISTRATORS = [
  { email: 'neerajsaxena@bharatfinance.capital', displayName: 'Neeraj Saxena' },
  { email: 'anmolsaxena@bharatfinance.capital', displayName: 'Anmol Saxena' },
];
const ALLOWED_BY_EMAIL = new Map(
  ALLOWED_ADMINISTRATORS.map(account => [account.email, account])
);

function isUserNotFound(error) {
  return error?.code === 'auth/user-not-found';
}

async function getAccountStatus(account) {
  try {
    const user = await adminAuth.getUserByEmail(account.email);
    return {
      ...account,
      exists: true,
      emailVerified: Boolean(user.emailVerified),
      disabled: Boolean(user.disabled),
      role: user.customClaims?.role || 'unassigned',
      displayName: user.displayName || account.displayName,
    };
  } catch (error) {
    if (isUserNotFound(error)) {
      return {
        ...account,
        exists: false,
        emailVerified: false,
        disabled: false,
        role: 'missing',
      };
    }
    throw error;
  }
}

async function writeAudit(actor, action, targetUser, metadata = {}) {
  try {
    await audit(actor, action, 'firebaseUser', targetUser.uid, {
      targetEmail: targetUser.email || '',
      ...metadata,
    });
  } catch (error) {
    // The role change itself is authoritative; an audit write failure should
    // not report a successful role change as failed after the fact.
    console.error('admin-provision-administrators audit failed', error);
  }
}

export default async request => {
  if (!['GET', 'POST'].includes(request.method)) {
    return methodNotAllowed('GET, POST');
  }

  try {
    const actor = await requireUser(request, ['admin']);

    if (request.method === 'GET') {
      const accounts = await Promise.all(ALLOWED_ADMINISTRATORS.map(getAccountStatus));
      return json(200, { accounts });
    }

    const body = await parseJson(request);
    if (!body) return badRequest('Invalid administrator action.');

    const email = safeString(body.email, 160).toLowerCase();
    const action = safeString(body.action, 48);
    const account = ALLOWED_BY_EMAIL.get(email);

    if (!account) {
      return badRequest('This email address is not on the administrator allowlist.', 403);
    }
    if (!['generate-verification-link', 'grant-admin'].includes(action)) {
      return badRequest('Choose a valid administrator action.');
    }

    await rateLimit(actor, 'admin-account-provisioning', 10, 60 * 60 * 1000);

    let targetUser;
    try {
      targetUser = await adminAuth.getUserByEmail(account.email);
    } catch (error) {
      if (isUserNotFound(error)) {
        return badRequest(
          'This Firebase Authentication account does not exist yet. Create the account with this exact email address first.',
          404
        );
      }
      throw error;
    }

    if (targetUser.disabled) {
      return badRequest('This Firebase account is disabled. Enable it before continuing.', 409);
    }

    if (action === 'generate-verification-link') {
      if (targetUser.emailVerified) {
        return badRequest('This email is already verified. Refresh the account status and grant admin access.', 409);
      }

      const verificationLink = await adminAuth.generateEmailVerificationLink(account.email);
      await writeAudit(actor, 'admin-account.verification-link-generated', targetUser);
      return json(200, {
        success: true,
        email: account.email,
        verificationLink,
        message: 'Verification link generated. Send it only to this account’s matching mailbox.',
      });
    }

    if (!targetUser.emailVerified) {
      return badRequest('Verify this email address before granting administrator access.', 409);
    }

    const previousClaims = targetUser.customClaims || {};
    const nextClaims = { ...previousClaims, role: 'admin' };
    delete nextClaims.agentType;
    delete nextClaims.agentId;

    // Save the Firestore profile before granting the privileged custom claim.
    // The profile role is not authoritative for access; Firebase custom claims
    // remain the sole role source in the client and protected API functions.
    const profileRef = db.collection('users').doc(targetUser.uid);
    const profileSnapshot = await profileRef.get();
    const previousProfile = profileSnapshot.exists ? profileSnapshot.data() : null;

    await profileRef.set({
      email: targetUser.email || account.email,
      displayName: targetUser.displayName || account.displayName,
      role: 'admin',
      agentType: FieldValue.delete(),
      agentId: FieldValue.delete(),
      adminProvisionedBy: actor.email || actor.uid,
      adminProvisionedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });

    try {
      await adminAuth.setCustomUserClaims(targetUser.uid, nextClaims);
    } catch (error) {
      // If claim assignment fails, restore only the profile fields this
      // operation touched. No administrator custom claim was granted.
      try {
        const fields = [
          'email',
          'displayName',
          'role',
          'agentType',
          'agentId',
          'adminProvisionedBy',
          'adminProvisionedAt',
          'updatedAt',
        ];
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
        console.error('admin-provision-administrators profile rollback failed', rollbackError);
      }
      throw error;
    }

    await writeAudit(actor, 'admin-account.role-granted', targetUser, {
      previousRole: targetUser.customClaims?.role || 'unassigned',
      role: 'admin',
    });

    return json(200, {
      success: true,
      email: account.email,
      role: 'admin',
      message: 'Administrator access granted. The user must sign out and sign back in to refresh their permissions.',
    });
  } catch (error) {
    console.error('admin-provision-administrators', error);
    return json(errorStatus(error), {
      error: error.message || 'Could not manage administrator access.',
    });
  }
};
