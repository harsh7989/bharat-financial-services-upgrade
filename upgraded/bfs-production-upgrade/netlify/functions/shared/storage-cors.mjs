function normalizeOrigin(value) {
  try {
    return new URL(value).origin;
  } catch {
    return '';
  }
}

function listContains(values, expected) {
  return String(values || '')
    .split(',')
    .map(value => value.trim().toLowerCase())
    .includes(expected.toLowerCase());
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

    // Filebase documents full origins or a global "*" entry. Do not assume
    // partial hostname wildcard patterns are supported by its CORS engine.
    if (!origins.some(value => value === '*' || normalizeOrigin(value) === normalizedOrigin)) return false;

    return requestHeaders.every(header =>
      headers.some(value =>
        value === '*' || String(value).toLowerCase() === String(header).toLowerCase(),
      ),
    );
  });
}

export function validateFilebasePutPreflight({ status, allowOrigin, allowMethods, allowHeaders }, origin, requestHeaders = ['content-type']) {
  const normalizedOrigin = normalizeOrigin(origin);
  const originAllowed = allowOrigin === '*' || normalizeOrigin(allowOrigin) === normalizedOrigin;
  const methodsAllowed = listContains(allowMethods, 'PUT');
  const headersAllowed = requestHeaders.every(header =>
    String(allowHeaders || '').trim() === '*' || listContains(allowHeaders, header),
  );

  return {
    ok: Number(status) >= 200 && Number(status) < 300 && Boolean(normalizedOrigin) &&
      originAllowed && methodsAllowed && headersAllowed,
    status: Number(status) || 0,
    originAllowed,
    methodsAllowed,
    headersAllowed,
    allowOrigin: allowOrigin || '',
    allowMethods: allowMethods || '',
    allowHeaders: allowHeaders || '',
  };
}

export async function probeFilebasePutPreflight(uploadUrl, origin, requestHeaders = ['content-type']) {
  const response = await fetch(uploadUrl, {
    method: 'OPTIONS',
    headers: {
      Origin: origin,
      'Access-Control-Request-Method': 'PUT',
      'Access-Control-Request-Headers': requestHeaders.join(', '),
    },
  });

  return validateFilebasePutPreflight({
    status: response.status,
    allowOrigin: response.headers.get('access-control-allow-origin'),
    allowMethods: response.headers.get('access-control-allow-methods'),
    allowHeaders: response.headers.get('access-control-allow-headers'),
  }, origin, requestHeaders);
}
