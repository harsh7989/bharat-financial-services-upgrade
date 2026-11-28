import { createHash } from 'node:crypto';
import { db, FieldValue } from './admin.mjs';

// Per-authenticated-user abuse control. This is not a substitute for edge/IP WAF rules.
export async function rateLimit(user, action, maxRequests, windowMs) {
  const key = createHash('sha256').update(`${user.uid}:${action}`).digest('hex');
  const ref = db.collection('rateLimits').doc(key);
  const now = Date.now();
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    const data = snap.exists ? snap.data() : {};
    const inWindow = Number(data.windowStartMs || 0) + windowMs > now;
    const count = inWindow ? Number(data.count || 0) : 0;
    if (count >= maxRequests) {
      throw Object.assign(new Error('Too many requests. Please wait a little and try again.'), { status: 429 });
    }
    tx.set(ref, {
      uid: user.uid, action, count: count + 1,
      windowStartMs: inWindow ? data.windowStartMs : now,
      updatedAt: FieldValue.serverTimestamp(),
    });
  });
}
