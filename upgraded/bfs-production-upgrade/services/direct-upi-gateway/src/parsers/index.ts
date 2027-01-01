import { sha256Hex, sanitizeLogText } from '../security.js';
import type { BankCode, CreditAlertInput, ParseConfidence, ParsedCreditAlert } from '../types.js';
import {
  checkCreditEligibility,
  extractAccountLast4,
  extractInrAmountPaise,
  extractSenderVpa,
  extractUtr,
} from './amount.js';
import { detectBankProfile } from './banks.js';

export interface ParseOptions {
  bankFilterMode?: string; // "all" or comma-separated codes e.g. "pnb,famapp"
  extraTrustedSenders?: string[];
  nowMs?: number;
}

export function isBankAllowed(bankCode: BankCode, bankFilterMode = 'all'): boolean {
  const mode = String(bankFilterMode || 'all').trim().toLowerCase();
  if (!mode || mode === 'all' || mode === '*') return true;
  const allowed = mode.split(',').map(s => s.trim()).filter(Boolean);
  return allowed.includes(bankCode);
}

export function parseCreditAlert(input: CreditAlertInput, options: ParseOptions = {}): ParsedCreditAlert {
  const subject = String(input.subject || '').trim();
  const body = String(input.body || '').trim();
  const fullText = subject ? `${subject}\n${body}` : body;
  const occurredAtMs = Number.isFinite(input.receivedAtMs) ? Number(input.receivedAtMs) : (options.nowMs ?? Date.now());
  const rawHash = sha256Hex(
    `${input.channel}|${input.externalMessageId || ''}|${input.sender.trim().toLowerCase()}|${subject}|${body.slice(0, 4000)}`,
  );
  const snippet = sanitizeLogText(fullText, 180);

  const bankDetection = detectBankProfile({
    channel: input.channel,
    sender: input.sender,
    fullText,
    extraTrustedSenders: options.extraTrustedSenders,
  });

  const baseResult: ParsedCreditAlert = {
    accepted: false,
    bankCode: bankDetection.code,
    channel: input.channel,
    amountPaise: 0,
    utr: null,
    senderVpa: null,
    receivingVpa: input.receivingVpa ? String(input.receivingVpa).trim().toLowerCase() : null,
    accountLast4: null,
    occurredAtMs,
    rawHash,
    confidence: 'review',
    trustedSender: bankDetection.trustedSender,
    sender: sanitizeLogText(input.sender, 120),
    subject: sanitizeLogText(subject, 140),
    snippet,
  };

  if (!isBankAllowed(bankDetection.code, options.bankFilterMode)) {
    return { ...baseResult, reason: `bank_filtered:${bankDetection.code}` };
  }

  const eligibility = checkCreditEligibility(fullText);
  if (!eligibility.ok) {
    return { ...baseResult, reason: eligibility.reason };
  }

  const amountPaise = extractInrAmountPaise(fullText);
  if (amountPaise === null) {
    return { ...baseResult, reason: 'amount_not_found' };
  }

  const utr = extractUtr(fullText);
  const senderVpa = extractSenderVpa(fullText);
  const accountLast4 = extractAccountLast4(fullText);

  let confidence: ParseConfidence = 'review';
  if (bankDetection.trustedSender && bankDetection.code !== 'generic') {
    confidence = utr ? 'high' : 'medium';
  } else if (bankDetection.trustedSender && bankDetection.code === 'generic' && utr) {
    confidence = 'medium';
  }

  return {
    ...baseResult,
    accepted: true,
    amountPaise,
    utr,
    senderVpa,
    accountLast4,
    confidence,
  };
}

export { BANK_PROFILES } from './banks.js';
export { parseInrToPaise, extractInrAmountPaise, extractUtr, extractSenderVpa, extractAccountLast4 } from './amount.js';
