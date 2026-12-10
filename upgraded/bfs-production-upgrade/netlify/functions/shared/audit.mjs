import { db, FieldValue } from './admin.mjs';
import { randomUUID } from 'node:crypto';

export async function audit(user, action, targetType, targetId, metadata = {}) {
  await db.collection('auditLogs').doc(randomUUID()).set({
    actorUid: user.uid, actorEmail: user.email || '', actorRole: user.role,
    action, targetType, targetId, metadata,
    createdAt: FieldValue.serverTimestamp(),
  });
}
