import { createHash } from 'node:crypto';

export function validateLeadCreateIdempotencyKey(value) {
  const key = typeof value === 'string' ? value.trim() : '';
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(key)) {
    throw Object.assign(new Error('A valid lead submission request key is required.'), { status: 400 });
  }
  return key;
}

export function hashLeadCreateIdempotencyKey(uid, key) {
  return createHash('sha256').update(String(uid) + ':' + String(key)).digest('hex');
}

export function hashLeadCreatePayload(payload) {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}
