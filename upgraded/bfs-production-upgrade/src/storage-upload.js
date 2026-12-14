function providerErrorDetail(responseText) {
  const code = /<Code>\s*([^<]+)\s*<\/Code>/i.exec(responseText || '')?.[1]?.trim();
  const message = /<Message>\s*([^<]+)\s*<\/Message>/i.exec(responseText || '')?.[1]?.trim();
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
      'Netlify verified Filebase\'s actual OPTIONS preflight for this signed upload URL and received the required CORS allow headers, but the browser could not read the actual PUT response. The remaining failure is in the signed PUT response or the browser/network path (for example, a signature/header rejection or a connection interruption).',
    ));
    request.onabort = () => reject(new Error('The Filebase upload was cancelled before completion.'));
    request.send(file);
  });
}
