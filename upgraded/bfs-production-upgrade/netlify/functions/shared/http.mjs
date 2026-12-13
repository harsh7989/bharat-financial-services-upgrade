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
  // Netlify assigns a unique deploy-preview-N hostname to each PR. Permit
  // only HTTPS previews for this exact BFS site; Firebase bearer-token
  // verification is still required by requireUser for every protected call.
  const isApprovedDeployPreview = /^https:\/\/deploy-preview-\d+--bharatfinservadmin\.netlify\.app$/i.test(normalizedOrigin);

  if (!allowedOrigins.length) return Boolean(origin) && isApprovedDeployPreview;
  if (!origin) return true; // Non-browser callers still need a valid Firebase bearer token.
  return allowedOrigins.includes(normalizedOrigin) || isApprovedDeployPreview;
}

export function methodNotAllowed(allowed) {
  return json(405, { error: `Method not allowed. Use ${allowed}.` }, { allow: allowed });
}
