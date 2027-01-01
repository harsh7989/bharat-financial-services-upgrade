import type { BankCode } from '../types.js';

export interface BankParserProfile {
  code: Exclude<BankCode, 'generic'>;
  name: string;
  senderEmailDomains: string[];
  dltSenderRegex: RegExp;
  bodyHintRegex: RegExp;
}

/**
 * Pluggable registry of major Indian banks & UPI apps.
 * Sender domains and DLT SMS header patterns act as a trust gate so spoofed
 * plain emails/texts never auto-verify an order.
 */
export const BANK_PROFILES: BankParserProfile[] = [
  {
    code: 'pnb',
    name: 'Punjab National Bank',
    senderEmailDomains: ['pnb.co.in', 'pnbindia.in', 'alerts.pnb.co.in', 'netpnb.com'],
    dltSenderRegex: /^(?:[A-Z]{2}-)?PNB(?:SMS|BNK|IN|ALR|TXN|OTP|UPI)?$/i,
    bodyHintRegex: /\b(?:punjab\s+national\s+bank|pnb)\b/i,
  },
  {
    code: 'famapp',
    name: 'FamApp / FamPay',
    senderEmailDomains: ['fampay.in', 'famapp.in', 'trio.so'],
    dltSenderRegex: /^(?:[A-Z]{2}-)?(?:FAMPAY|FAMAPP|FAMCRD|FAMUPI)$/i,
    bodyHintRegex: /\b(?:famapp|fampay|fam\s*x|fam\s+upi)\b/i,
  },
  {
    code: 'hdfc',
    name: 'HDFC Bank',
    senderEmailDomains: ['hdfcbank.net', 'hdfcbank.com', 'alerts.hdfcbank.net'],
    dltSenderRegex: /^(?:[A-Z]{2}-)?HDFC(?:BK|BNK|CB|ALR)?$/i,
    bodyHintRegex: /\bhdfc\s*bank\b/i,
  },
  {
    code: 'icici',
    name: 'ICICI Bank',
    senderEmailDomains: ['icicibank.com', 'alerts.icicibank.com'],
    dltSenderRegex: /^(?:[A-Z]{2}-)?ICICI(?:B|BK|BNK)?$/i,
    bodyHintRegex: /\bicici\s*bank\b/i,
  },
  {
    code: 'sbi',
    name: 'State Bank of India',
    senderEmailDomains: ['sbi.co.in', 'onlinesbi.sbi', 'alerts.sbi.co.in'],
    dltSenderRegex: /^(?:[A-Z]{2}-)?(?:SBIINB|SBIPSG|SBIUPI|CBSSBI|SBIBNK|ATMSBI|SBIALR)$/i,
    bodyHintRegex: /\b(?:state\s+bank\s+of\s+india|sbi\s*(?:upi|a\/c|acct|account)?)\b/i,
  },
  {
    code: 'axis',
    name: 'Axis Bank',
    senderEmailDomains: ['axisbank.com', 'alerts.axisbank.com'],
    dltSenderRegex: /^(?:[A-Z]{2}-)?AXIS(?:BK|BNK|UP|AL)?$/i,
    bodyHintRegex: /\baxis\s*bank\b/i,
  },
  {
    code: 'kotak',
    name: 'Kotak Mahindra / 811',
    senderEmailDomains: ['kotak.com', 'kotakbank.com', 'alerts.kotak.com'],
    dltSenderRegex: /^(?:[A-Z]{2}-)?KOTAK(?:B|BK|BNK)?$/i,
    bodyHintRegex: /\bkotak\b/i,
  },
  {
    code: 'bob',
    name: 'Bank of Baroda',
    senderEmailDomains: ['bankofbaroda.co.in', 'bankofbaroda.com', 'barodabnk.in'],
    dltSenderRegex: /^(?:[A-Z]{2}-)?BOB(?:SMS|TXN|BNK|UPI|CRM)?$/i,
    bodyHintRegex: /\b(?:bank\s+of\s+baroda|bob\s+a\/c)\b/i,
  },
  {
    code: 'canara',
    name: 'Canara Bank',
    senderEmailDomains: ['canarabank.com', 'canarabank.in'],
    dltSenderRegex: /^(?:[A-Z]{2}-)?CAN(?:BNK|BK|ARA|UPI)?$/i,
    bodyHintRegex: /\bcanara\s*bank\b/i,
  },
  {
    code: 'union',
    name: 'Union Bank of India',
    senderEmailDomains: ['unionbankofindia.co.in', 'unionbankofindia.bank.in', 'unionbankonline.co.in'],
    dltSenderRegex: /^(?:[A-Z]{2}-)?(?:UBOI|UNIONB|UNIBNK|UOBIND)$/i,
    bodyHintRegex: /\bunion\s+bank\s+of\s+india\b/i,
  },
  {
    code: 'federal',
    name: 'Federal Bank',
    senderEmailDomains: ['federalbank.co.in', 'fednetbank.com'],
    dltSenderRegex: /^(?:[A-Z]{2}-)?FED(?:BNK|BK|SMS|UPI)?$/i,
    bodyHintRegex: /\bfederal\s*bank\b/i,
  },
  {
    code: 'indusind',
    name: 'IndusInd Bank',
    senderEmailDomains: ['indusind.com'],
    dltSenderRegex: /^(?:[A-Z]{2}-)?(?:INDUSB|INDUS|INDBKL|INDUPI)$/i,
    bodyHintRegex: /\bindusind\b/i,
  },
  {
    code: 'idfc',
    name: 'IDFC FIRST Bank',
    senderEmailDomains: ['idfcfirstbank.com', 'idfcbank.com'],
    dltSenderRegex: /^(?:[A-Z]{2}-)?IDFC(?:FB|BK|B)?$/i,
    bodyHintRegex: /\bidfc\s*first\b/i,
  },
  {
    code: 'yesbank',
    name: 'Yes Bank',
    senderEmailDomains: ['yesbank.in', 'yesbank.co.in'],
    dltSenderRegex: /^(?:[A-Z]{2}-)?YES(?:BNK|BK|UPI)?$/i,
    bodyHintRegex: /\byes\s*bank\b/i,
  },
  {
    code: 'indianbank',
    name: 'Indian Bank',
    senderEmailDomains: ['indianbank.in', 'indianbank.co.in'],
    dltSenderRegex: /^(?:[A-Z]{2}-)?(?:INDBNK|INDIB|INDBKI)$/i,
    bodyHintRegex: /\bindian\s+bank\b/i,
  },
  {
    code: 'paytm',
    name: 'Paytm / Paytm Payments Bank',
    senderEmailDomains: ['paytm.com', 'paytmbank.com', 'alerts.paytm.com'],
    dltSenderRegex: /^(?:[A-Z]{2}-)?(?:PAYTM|PYTM|PTMPB|PYTMBK)$/i,
    bodyHintRegex: /\bpaytm\b/i,
  },
  {
    code: 'phonepe',
    name: 'PhonePe',
    senderEmailDomains: ['phonepe.com', 'alerts.phonepe.com'],
    dltSenderRegex: /^(?:[A-Z]{2}-)?(?:PHNPE|PHONEPE|PPEUPI)$/i,
    bodyHintRegex: /\bphonepe\b/i,
  },
  {
    code: 'gpay',
    name: 'Google Pay',
    senderEmailDomains: ['google.com', 'payments.google.com'],
    dltSenderRegex: /^(?:[A-Z]{2}-)?(?:GPAY|GOOGLE|GPYUPI)$/i,
    bodyHintRegex: /\b(?:google\s*pay|gpay)\b/i,
  },
  {
    code: 'cred',
    name: 'CRED',
    senderEmailDomains: ['cred.club'],
    dltSenderRegex: /^(?:[A-Z]{2}-)?CRED(?:CL|UP|PY)?$/i,
    bodyHintRegex: /\bcred\s*(?:pay|upi)?\b/i,
  },
];

export function extractSenderEmailDomain(sender: string): string {
  const raw = String(sender || '').trim().toLowerCase();
  const angleMatch = raw.match(/<[^>]*@([a-z0-9.-]+)>/i);
  if (angleMatch && angleMatch[1]) return angleMatch[1].toLowerCase();
  const plainMatch = raw.match(/@([a-z0-9.-]+)/i);
  if (plainMatch && plainMatch[1]) return plainMatch[1].toLowerCase();
  return '';
}

export function cleanDltHeader(sender: string): string {
  return String(sender || '')
    .trim()
    .replace(/^(?:[A-Z]{2}-)?/i, '')
    .replace(/[^A-Za-z0-9_-]/g, '')
    .toUpperCase();
}

export function domainMatchesAllowlist(domain: string, allowlist: string[]): boolean {
  if (!domain) return false;
  return allowlist.some(allowed => {
    const clean = allowed.trim().toLowerCase();
    if (!clean) return false;
    return domain === clean || domain.endsWith(`.${clean}`);
  });
}

export function detectBankProfile(params: {
  channel: 'email' | 'sms' | 'app_push';
  sender: string;
  fullText: string;
  extraTrustedSenders?: string[];
}): { code: BankCode; trustedSender: boolean } {
  const { channel, sender, fullText, extraTrustedSenders = [] } = params;
  const senderDomain = extractSenderEmailDomain(sender);
  const senderClean = String(sender || '').trim().toLowerCase();
  const normalizedExtra = extraTrustedSenders.map(s => s.trim().toLowerCase()).filter(Boolean);

  // 1. Check strict sender domain / DLT header / package name match first.
  for (const profile of BANK_PROFILES) {
    if (channel === 'email' && domainMatchesAllowlist(senderDomain, profile.senderEmailDomains)) {
      return { code: profile.code, trustedSender: true };
    }
    if (channel === 'sms' && profile.dltSenderRegex.test(sender.trim())) {
      return { code: profile.code, trustedSender: true };
    }
    if (
      channel === 'app_push' &&
      (senderClean.includes(profile.code) ||
        profile.senderEmailDomains.some(d => senderClean.includes(d.split('.')[0])))
    ) {
      return { code: profile.code, trustedSender: true };
    }
  }

  // 2. Check operator-configured extra trusted senders (e.g. forwarded inbox alias or custom app package).
  const isExtraTrusted = normalizedExtra.some(
    entry => senderDomain === entry || senderDomain.endsWith(`.${entry}`) || senderClean === entry || senderClean.endsWith(entry),
  );

  // 3. Fallback: identify bank by body text (untrusted unless explicitly allowlisted).
  for (const profile of BANK_PROFILES) {
    if (profile.bodyHintRegex.test(fullText)) {
      return { code: profile.code, trustedSender: isExtraTrusted };
    }
  }

  return { code: 'generic', trustedSender: isExtraTrusted };
}
