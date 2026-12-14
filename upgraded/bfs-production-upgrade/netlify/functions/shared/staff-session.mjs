export function nextStaffValidAfter(now = Date.now()) {
  if (!Number.isFinite(now) || now < 0) {
    throw new TypeError('A valid current time is required.');
  }
  // Firebase auth_time has one-second precision. Use the next second as the
  // cutoff so a token issued in the activation second cannot be reused.
  return Math.floor(now / 1000) + 1;
}

export function staffAuthTimeIsFresh(authTime, validAfter) {
  const authenticatedAt = Number(authTime);
  const cutoff = Number(validAfter);
  return Number.isFinite(authenticatedAt) && Number.isFinite(cutoff)
    && authenticatedAt >= cutoff;
}
