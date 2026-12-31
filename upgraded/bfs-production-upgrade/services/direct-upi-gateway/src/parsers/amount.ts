/**
 * Converts an Indian currency amount string (e.g. "1,25,000.50", "499", "1.05")
 * into exact integer paise to avoid floating-point comparison issues.
 */
export function parseInrToPaise(raw: string): number | null {
  const cleaned = String(raw || '')
    .trim()
    .replace(/,/g, '')
    .replace(/\s+/g, '');
  if (!/^\d{1,9}(?:\.\d{1,2})?$/.test(cleaned)) return null;
  const [rupeesStr, paiseStr = ''] = cleaned.split('.');
  const rupees = Number(rupeesStr);
  const paise = Number(paiseStr.padEnd(2, '0'));
  if (!Number.isSafeInteger(rupees) || !Number.isSafeInteger(paise)) return null;
  const total = rupees * 100 + paise;
  return total > 0 ? total : null;
}

/**
 * Extracts a currency amount near common INR prefixes (Rs., INR, ₹).
 */
export function extractInrAmountPaise(text: string): number | null {
  const normalized = String(text || '').replace(/\u00A0/g, ' ');
  const patterns: RegExp[] = [
    /(?:credited(?:\s+(?:with|by|for))?|received|deposited)\s*(?:of|with|by|:)?\s*(?:₹|INR|Rs\.?)\s*([0-9][0-9,]*(?:\.\d{1,2})?)/i,
    /(?:₹|INR|Rs\.?)\s*([0-9][0-9,]*(?:\.\d{1,2})?)\s*(?:has\s+been\s+|is\s+)?(?:credited|received|deposited)/i,
    /(?:amt|amount)\s*[:=-]?\s*(?:₹|INR|Rs\.?)\s*([0-9][0-9,]*(?:\.\d{1,2})?)/i,
    /(?:₹|INR|Rs\.?)\s*([0-9][0-9,]*(?:\.\d{1,2})?)/i,
    /\bcredited\s+(?:by|with)\s+([0-9][0-9,]*\.\d{1,2})\b/i,
  ];
  for (const re of patterns) {
    const m = normalized.match(re);
    if (m && m[1]) {
      const paise = parseInrToPaise(m[1]);
      if (paise !== null) return paise;
    }
  }
  return null;
}

/**
 * Extracts a 12-digit UPI RRN/UTR or bank transaction reference when present.
 */
export function extractUtr(text: string): string | null {
  const normalized = String(text || '');
  const patterns: RegExp[] = [
    /(?:UTR(?:\s*No\.?)?|RRN|UPI\s*Ref(?:erence)?(?:\s*No\.?)?)\s*[:#/-]?\s*([A-Z0-9]{10,22})/i,
    /\bUPI\/(?:CR|P2A|P2M)\/(\d{12})\b/i,
    /(?:Ref(?:\s*No\.?|\.)?|Txn\s*(?:ID|Ref|No\.?)|Transaction\s*(?:ID|Ref(?:erence)?))\s*[:#/-]?\s*([A-Z0-9]{10,22})/i,
    /\b(\d{12})\b/,
  ];
  for (const re of patterns) {
    const m = normalized.match(re);
    if (!m || !m[1]) continue;
    const candidate = m[1].toUpperCase();
    // Avoid mistaking phone numbers (10 digits starting with 6-9) or dates for UTRs.
    if (/^[6-9]\d{9}$/.test(candidate)) continue;
    if (/^20\d{6}$/.test(candidate)) continue;
    if (/^\d{12}$/.test(candidate) || (candidate.length >= 10 && /[0-9]/.test(candidate))) {
      return candidate;
    }
  }
  return null;
}

/**
 * Extracts sender VPA (handle@bank) while avoiding normal email addresses.
 */
export function extractSenderVpa(text: string): string | null {
  const matches = String(text || '').match(/\b([a-zA-Z0-9._-]{2,64}@[a-zA-Z]{2,20})\b/g) || [];
  for (const candidate of matches) {
    const lower = candidate.toLowerCase();
    // Skip email domains that contain a dot after @ (not matched above) or common non-VPA noise.
    if (lower.endsWith('@gmail') || lower.endsWith('@yahoo') || lower.endsWith('@outlook')) continue;
    if (lower.includes('noreply') || lower.includes('no-reply') || lower.includes('alerts')) continue;
    return lower;
  }
  return null;
}

/**
 * Extracts the last 4 digits of the credited bank account if present.
 */
export function extractAccountLast4(text: string): string | null {
  const m = String(text || '').match(/(?:A\/c|Acct?|Account|account\s+no\.?)\s*(?:no\.?\s*)?(?:ending(?:\s+with)?|x+|\*+)?[\s.:-]*[xX*]*(\d{3,4})\b/i);
  return m && m[1] ? m[1].padStart(4, 'X') : null;
}

const NON_CREDIT_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /\b(?:otp|one[\s-]?time\s+password|verification\s+code|login\s+code)\b/i, reason: 'otp_message' },
  { re: /\b(?:debited|withdrawn|spent|deducted|auto[\s-]?debit|standing\s+instruction\s+executed)\b/i, reason: 'debit_alert' },
  { re: /\b(?:you\s+(?:have\s+)?paid|paid\s+to|sent\s+(?:rs\.?|inr|₹)|money\s+sent|transfer\s+to)\b/i, reason: 'outgoing_payment' },
  { re: /\b(?:failed|declined|unsuccessful|rejected|timed\s+out|could\s+not\s+be\s+completed)\b/i, reason: 'failed_transaction' },
  { re: /\b(?:reversed|reversal|chargeback|refund\s+initiated)\b/i, reason: 'reversal_or_refund' },
  { re: /\b(?:emi\s+due|bill\s+due|payment\s+due|reminder|minimum\s+amount\s+due)\b/i, reason: 'bill_reminder' },
  { re: /\b(?:mandate\s+(?:created|approved|registered|paused|revoked)|autopay\s+(?:set|created))\b/i, reason: 'mandate_notice' },
  { re: /\b(?:cashback\s+offer|flat\s+\d+%|win\s+up\s+to|scratch\s+card\s+to\s+win|refer\s+and\s+earn|apply\s+now\s+for\s+(?:loan|card))\b/i, reason: 'promotional_message' },
];

const CREDIT_SIGNAL_RE = /\b(?:credited|received(?=\s|₹|INR|Rs\.?|\b)|deposited|credit\s+alert|money\s+received|payment\s+received|UPI\/CR|CR\s+to\s+A\/c|added\s+to\s+(?:your\s+)?(?:wallet|account|fam))\b/i;

function stripSecurityDisclaimers(text: string): string {
  return text
    .replace(/\bdisclaimer\s*:[\s\S]*$/i, ' ')
    .replace(/\b(?:please\s+)?(?:do\s+not|don't|never)\s+share\s+(?:your\s+)?[^.!?\n]*(?:otp|pin|cvv|password|mpin|card\s+details)[^.!?\n]*[.!?]?/gi, ' ');
}

export function checkCreditEligibility(fullText: string): { ok: boolean; reason?: string } {
  const rawText = String(fullText || '').trim();
  if (!rawText) return { ok: false, reason: 'empty_body' };

  const text = stripSecurityDisclaimers(rawText).trim();
  if (!text) return { ok: false, reason: 'empty_body' };

  const hasCreditPhrase = CREDIT_SIGNAL_RE.test(text);
  // Check explicit non-credit / promo / OTP / debit patterns first.
  for (const rule of NON_CREDIT_PATTERNS) {
    if (rule.re.test(text)) {
      // Allow rare email footers like "if not initiated, report failed/debit" only if credit phrase appears early.
      if (rule.reason === 'debit_alert' || rule.reason === 'outgoing_payment') {
        const debitIdx = text.search(rule.re);
        const creditIdx = text.search(CREDIT_SIGNAL_RE);
        if (hasCreditPhrase && creditIdx !== -1 && creditIdx < 120 && debitIdx > 180) {
          continue;
        }
      }
      if (rule.reason === 'otp_message' || rule.reason === 'failed_transaction' || rule.reason === 'reversal_or_refund') {
        return { ok: false, reason: rule.reason };
      }
      if (!hasCreditPhrase) return { ok: false, reason: rule.reason };
      const ruleIdx = text.search(rule.re);
      if (ruleIdx < 160) return { ok: false, reason: rule.reason };
    }
  }

  if (!hasCreditPhrase) {
    return { ok: false, reason: 'no_credit_signal' };
  }
  return { ok: true };
}
