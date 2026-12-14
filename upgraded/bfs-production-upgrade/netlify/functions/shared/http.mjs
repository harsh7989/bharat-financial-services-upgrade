export function json(statusCode, body, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status: statusCode,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extraHeaders },
  });
}

export function badRequest(message, status = 400) {
  return json(status, { error: message });
}

export function parseJson(request) {
  return request.json().catch(() => null);
}

export function safeString(value, max = 300) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export function originAllowed(request) {
  const origin = request.headers.get('origin');
  const normalise = value => String(value || '').trim().replace(/\/+$/, '');
  const allowedOrigins = [
    ...(process.env.APP_ORIGINS || '').split(','),
    process.env.APP_ORIGIN || '',
  ].map(normalise).filter(Boolean);

  const normalizedOrigin = normalise(origin);
  // Netlify gives each PR its own preview hostname. Limit this exception to
  // HTTPS previews for the BFS dashboard site; protected functions still
  // require a valid Firebase bearer token.
  const isBfsDeployPreview = /^https:\/\/deploy-preview-\d+--bharatfinservadmin\.netlify\.app$/i.test(normalizedOrigin);
  if (!allowedOrigins.length) return Boolean(origin) && isBfsDeployPreview;
  if (!origin) return true; // Non-browser callers still need a valid Firebase bearer token.
  return allowedOrigins.includes(normalizedOrigin) || isBfsDeployPreview;
}

export function methodNotAllowed(allowed) {
  return json(405, { error: `Method not allowed. Use ${allowed}.` }, { allow: allowed });
}
