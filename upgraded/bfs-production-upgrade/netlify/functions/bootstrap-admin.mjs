import { timingSafeEqual } from 'node:crypto';
import { adminAuth } from './shared/admin.mjs';

export default async (request) => {
  if (request.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  const expected = process.env.ADMIN_BOOTSTRAP_SECRET || '';
  const supplied = request.headers.get('x-bootstrap-secret') || '';
  const allowedEmail = (process.env.ADMIN_BOOTSTRAP_EMAIL || '').trim().toLowerCase();

  if (!expected || !allowedEmail || !supplied) {
    return new Response(JSON.stringify({ error: 'Bootstrap is not configured' }), { status: 503 });
  }

  const a = Buffer.from(expected);
  const b = Buffer.from(supplied);

  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
  }

  try {
    const user = await adminAuth.getUserByEmail(allowedEmail);

if (!user.emailVerified) {
  return new Response(
    JSON.stringify({ error: 'Email is not verified. Verify it before admin setup.' }),
    { status: 403, headers: { 'Content-Type': 'application/json' } }
  );
}

    const claims = { ...(user.customClaims || {}), role: 'admin' };

    await adminAuth.setCustomUserClaims(user.uid, claims);

    return new Response(JSON.stringify({
      success: true,
      message: 'Main Admin role assigned. Sign out and sign in again.',
      email: allowedEmail
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  } catch (error) {
    return new Response(JSON.stringify({ error: error.message || 'Setup failed' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    });
  }
};
