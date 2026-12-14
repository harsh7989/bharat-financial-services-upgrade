function providerErrorDetail(responseText) {
  const code = /<Code>\\s*([^<]+)\\s*<\\/Code>/i.exec(responseText || '')?.[1]?.trim();
  const message = /<Message>\\s*([^<]+)\\s*<\\/Message>/i.exec(responseText || '')?.[1]?.trim();
  return { code, message: message ? message.slice(0, 180) : '' };
}

export function uploadToSignedUrl(uploadUrl, headers, file) {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('PUT', uploadUrl, true);
    for (const [name, value] of Object.entries(headers || {})) {
      request.setRequestHeader(name, value);
    }
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) {
        resolve({ status: request.status });
        return;
      }
      const detail = providerErrorDetail(request.responseText);
      const suffix = [detail.code, detail.message].filter(Boolean).join(': ');
      reject(new Error(
        `Filebase rejected the upload (HTTP ${request.status}${suffix ? ` — ${suffix}` : ''}).`,
      ));
    };
    request.onerror = () => reject(new Error(
      'The browser could not read a response from Filebase. The server checked the active bucket CORS rule for this preview origin, PUT, and Content-Type. This points to a browser/network or signed-request response failure; the generic "Failed to fetch" has been replaced with this stage-specific message.',
    ));
    request.onabort = () => reject(new Error('The Filebase upload was cancelled before completion.'));
    request.send(file);
  });
}
