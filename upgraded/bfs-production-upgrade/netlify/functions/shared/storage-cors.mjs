function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesS3Pattern(value, pattern) {
  if (typeof pattern !== 'string') return false;
  if (pattern === '*') return true;
  if ((pattern.match(/\\*/g) || []).length > 1) return false;
  const expression = pattern.split('*').map(escapeRegex).join('.*');
  return new RegExp(`^${expression}$`, 'i').test(value);
}

function normalizeOrigin(value) {
  try {
    return new URL(value).origin;
  } catch {
    return '';
  }
}

export function allowsFilebasePutCors(configuration, origin, requestHeaders = ['content-type']) {
  const normalizedOrigin = normalizeOrigin(origin);
  if (!normalizedOrigin) return false;
  const rules = Array.isArray(configuration?.CORSRules) ? configuration.CORSRules : [];

  return rules.some(rule => {
    const methods = Array.isArray(rule.AllowedMethods) ? rule.AllowedMethods : [];
    const origins = Array.isArray(rule.AllowedOrigins) ? rule.AllowedOrigins : [];
    const headers = Array.isArray(rule.AllowedHeaders) ? rule.AllowedHeaders : [];
    if (!methods.some(method => String(method).toUpperCase() === 'PUT')) return false;
    if (!origins.some(pattern => matchesS3Pattern(normalizedOrigin, pattern))) return false;
    return requestHeaders.every(header =>
      headers.some(pattern => matchesS3Pattern(String(header).toLowerCase(), String(pattern).toLowerCase())),
    );
  });
}
