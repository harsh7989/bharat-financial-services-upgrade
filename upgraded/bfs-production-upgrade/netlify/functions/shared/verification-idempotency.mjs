import { createHash } from 'node:crypto';

export function validateVerificationSubmissionId(value) {
  const submissionId = typeof value === 'string' ? value.trim() : '';
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(submissionId)) {
    throw Object.assign(new Error('A valid verification submission ID is required.'), { status: 400 });
  }
  return submissionId;
}

export function verificationIdempotencyDocumentId(uid, leadId, submissionId) {
  return createHash('sha256')
    .update(String(uid) + ':' + String(leadId) + ':' + String(submissionId))
    .digest('hex');
}

export function hashVerificationRequest(payload) {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}
