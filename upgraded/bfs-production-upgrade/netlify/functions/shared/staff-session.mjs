export function nextStaffValidAfter(now = Date.now()) {
  if (!Number.isFinite(now) || now < 0) {
    throw new TypeError('A valid current time is required.');
  }
  // Firebase auth_time has one-second precision. Use the next second as the
  // cutoff so a token issued in the activation second cannot be reused.
  return Math.floor(now / 1000) + 1;
}

function timestampSeconds(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const seconds = Number(value);
  return Number.isSafeInteger(seconds) && seconds >= 0 ? seconds : null;
}

export function staffAuthTimeIsFresh(authTime, validAfter) {
  const authenticatedAt = timestampSeconds(authTime);
  const cutoff = timestampSeconds(validAfter);
  return authenticatedAt !== null && cutoff !== null && authenticatedAt >= cutoff;
}
