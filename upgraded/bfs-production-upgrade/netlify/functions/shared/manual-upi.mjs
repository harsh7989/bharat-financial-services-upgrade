import { randomUUID, createHash } from 'node:crypto';

export function isManualUpiConfigured() {
  const vpa = String(process.env.BFS_UPI_VPA || '').trim();
  const name = String(process.env.BFS_UPI_NAME || '').trim();
  return /^[a-zA-Z0-9._-]{2,100}@[a-zA-Z0-9.-]{2,64}$/.test(vpa) && name.length >= 2;
}

export function createManualUpiOrderId() {
  return 'bfsupi_' + randomUUID().replaceAll('-', '');
}

export function formatINRFromPaise(paise) {
  if (!Number.isSafeInteger(Number(paise)) || Number(paise) < 0) {
    throw new Error('Invalid UPI amount.');
  }
  return (Number(paise) / 100).toFixed(2);
}

export function parseINRAmountToPaise(value) {
  const raw = String(value ?? '').trim();
  if (!/^\\d{1,6}(?:\\.\\d{1,2})?$/.test(raw)) return null;
  const [rupees, paise = ''] = raw.split('.');
  const amount = Number(rupees) * 100 + Number(paise.padEnd(2, '0') || 0);
  return Number.isSafeInteger(amount) && amount > 0 ? amount : null;
}

export function buildManualUpiUri({ vpa, payeeName, amountPaise, orderId, note }) {
  const normalizedVpa = String(vpa || '').trim();
  if (!/^[a-zA-Z0-9._-]{2,100}@[a-zA-Z0-9.-]{2,64}$/.test(normalizedVpa)) {
    throw new Error('The merchant UPI ID is not configured correctly.');
  }
  const amount = formatINRFromPaise(amountPaise);
  const reference = String(orderId || '').slice(0, 35);
  if (!reference) throw new Error('A payment reference is required.');
  const params = new URLSearchParams({
    pa: normalizedVpa,
    pn: String(payeeName || 'Bharat Financial Services').slice(0, 60),
    am: amount,
    cu: 'INR',
    tr: reference,
    tn: String(note || ('BFS payment ' + reference)).slice(0, 80),
  });
  return 'upi://pay?' + params.toString();
}

export function normalizeManualUpiUtr(value) {
  return String(value || '').trim().toUpperCase().replace(/\s+/g, '');
}

export function isValidManualUpiUtr(value) {
  const normalized = normalizeManualUpiUtr(value);
  return /^[A-Z0-9-]{6,35}$/.test(normalized);
}

export function manualUpiUtrLockId(utr) {
  return createHash('sha256').update(normalizeManualUpiUtr(utr)).digest('hex');
}

export function manualUpiPublicOrigin(request) {
  const canonical = String(process.env.BFS_PUBLIC_ORIGIN || process.env.APP_ORIGIN || '')
    .trim().replace(/\/+$/, '');
  if (canonical && /^https:\/\//i.test(canonical)) return canonical;
  const origin = String(request.headers.get('origin') || '').trim().replace(/\/+$/, '');
  if (origin && /^https:\/\//i.test(origin)) return origin;
  return 'https://bharatfinance.capital';
}

export function manualUpiShareUrl(request, orderId) {
  const origin = manualUpiPublicOrigin(request);
  return origin + '/pay-upi?order=' + encodeURIComponent(orderId);
}
