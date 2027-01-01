import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCreditAlert, parseInrToPaise } from '../src/parsers/index.ts';

test('parseInrToPaise handles Indian comma formatting and exact paise', () => {
  assert.equal(parseInrToPaise('1'), 100);
  assert.equal(parseInrToPaise('499.01'), 49901);
  assert.equal(parseInrToPaise('1,25,000.50'), 12500050);
  assert.equal(parseInrToPaise('0'), null);
  assert.equal(parseInrToPaise('-10'), null);
  assert.equal(parseInrToPaise('abc'), null);
});

const BANK_CASES = [
  {
    name: 'PNB SMS credit',
    input: { channel: 'sms' as const, sender: 'AD-PNBSMS', body: 'A/c X1234 credited with Rs.499.01 on 29-12-2026 thru UPI Ref 636512345678. -PNB' },
    bankCode: 'pnb', amountPaise: 49901, utr: '636512345678', trusted: true, confidence: 'high',
  },
  {
    name: 'PNB Email credit with commas',
    input: { channel: 'email' as const, sender: 'alerts@pnb.co.in', subject: 'Credit Alert', body: 'Dear Customer, INR 1,25,000.00 has been credited to your Account ending 5678 via UPI. RRN: 636599887766.' },
    bankCode: 'pnb', amountPaise: 12500000, utr: '636599887766', trusted: true, confidence: 'high',
  },
  {
    name: 'FamApp Email credit (test mode)',
    input: { channel: 'email' as const, sender: 'no-reply@fampay.in', subject: 'Money Received!', body: 'You received ₹1.02 from Rahul (rahul@okaxis) on FamApp. Transaction ID: 636500112233.' },
    bankCode: 'famapp', amountPaise: 102, utr: '636500112233', trusted: true, confidence: 'high',
  },
  {
    name: 'HDFC Email credit',
    input: { channel: 'email' as const, sender: 'alerts@hdfcbank.net', subject: 'UPI Credit', body: 'Rs. 1,500.00 has been credited to A/c **4321 via UPI/CR/636511112222 from customer@okhdfcbank.' },
    bankCode: 'hdfc', amountPaise: 150000, utr: '636511112222', trusted: true, confidence: 'high',
  },
  {
    name: 'ICICI SMS credit',
    input: { channel: 'sms' as const, sender: 'VM-ICICIB', body: 'ICICI Bank Acct XX9988 credited for Rs 999.03 on 29-Dec-26. UPI:636522223333.' },
    bankCode: 'icici', amountPaise: 99903, utr: '636522223333', trusted: true, confidence: 'high',
  },
  {
    name: 'SBI bare credited-by SMS (no Rs prefix)',
    input: { channel: 'sms' as const, sender: 'JD-SBIUPI', body: 'Dear UPI user A/C X4455 credited by 2500.00 on date 29Dec26 transfer from AMIT Refno 636533334444 -SBI' },
    bankCode: 'sbi', amountPaise: 250000, utr: '636533334444', trusted: true, confidence: 'high',
  },
  {
    name: 'SBI SMS credit with Rs prefix',
    input: { channel: 'sms' as const, sender: 'JD-SBIUPI', body: 'Dear SBI customer, Rs.2,500.00 credited to your A/c X4455 via UPI Ref No 636533334444.' },
    bankCode: 'sbi', amountPaise: 250000, utr: '636533334444', trusted: true, confidence: 'high',
  },
  {
    name: 'Axis Bank SMS credit',
    input: { channel: 'sms' as const, sender: 'VK-AXISBK', body: 'INR 750.00 credited to A/c no. XX1122 on 29-12-26. UPI Ref 636544445555 - Axis Bank' },
    bankCode: 'axis', amountPaise: 75000, utr: '636544445555', trusted: true, confidence: 'high',
  },
  {
    name: 'Kotak 811 SMS credit',
    input: { channel: 'sms' as const, sender: 'AX-KOTAKB', body: 'Received Rs.499.00 in Kotak Bank A/c X8877 via UPI. Ref: 636555556666.' },
    bankCode: 'kotak', amountPaise: 49900, utr: '636555556666', trusted: true, confidence: 'high',
  },
  {
    name: 'Bank of Baroda SMS credit',
    input: { channel: 'sms' as const, sender: 'AD-BOBTXN', body: 'Rs.1200.00 credited to A/c XXXX2211 in Bank of Baroda. RRN 636566667777.' },
    bankCode: 'bob', amountPaise: 120000, utr: '636566667777', trusted: true, confidence: 'high',
  },
  {
    name: 'Canara Bank SMS credit',
    input: { channel: 'sms' as const, sender: 'VM-CANBNK', body: 'An amount of INR 300.00 has been credited to your Canara Bank A/c ending 9090. UTR 636577778888.' },
    bankCode: 'canara', amountPaise: 30000, utr: '636577778888', trusted: true, confidence: 'high',
  },
  {
    name: 'Union Bank SMS credit',
    input: { channel: 'sms' as const, sender: 'AD-UBOI', body: 'Union Bank of India: A/c X3344 credited with Rs.650.00. Ref No 636588889999.' },
    bankCode: 'union', amountPaise: 65000, utr: '636588889999', trusted: true, confidence: 'high',
  },
  {
    name: 'Federal Bank SMS credit',
    input: { channel: 'sms' as const, sender: 'VD-FEDBNK', body: 'Federal Bank: Rs 800.00 credited to your A/c X1212 via UPI. Ref 636512121212.' },
    bankCode: 'federal', amountPaise: 80000, utr: '636512121212', trusted: true, confidence: 'high',
  },
  {
    name: 'IndusInd Bank SMS credit',
    input: { channel: 'sms' as const, sender: 'JM-INDUSB', body: 'IndusInd A/c X4545 credited with INR 1,000.00. UPI Ref 636513131313.' },
    bankCode: 'indusind', amountPaise: 100000, utr: '636513131313', trusted: true, confidence: 'high',
  },
  {
    name: 'IDFC FIRST SMS credit',
    input: { channel: 'sms' as const, sender: 'AX-IDFCFB', body: 'Your IDFC FIRST Bank A/c ending 7878 is credited with Rs.500.05. Ref 636514141414.' },
    bankCode: 'idfc', amountPaise: 50005, utr: '636514141414', trusted: true, confidence: 'high',
  },
  {
    name: 'Yes Bank SMS credit',
    input: { channel: 'sms' as const, sender: 'VK-YESBNK', body: 'INR 450.00 credited to Yes Bank A/c X9900 via UPI. RRN 636515151515.' },
    bankCode: 'yesbank', amountPaise: 45000, utr: '636515151515', trusted: true, confidence: 'high',
  },
  {
    name: 'Indian Bank SMS credit',
    input: { channel: 'sms' as const, sender: 'AD-INDBNK', body: 'Indian Bank: A/c X6677 credited Rs.150.00. UPI Ref 636516161616.' },
    bankCode: 'indianbank', amountPaise: 15000, utr: '636516161616', trusted: true, confidence: 'high',
  },
  {
    name: 'Paytm App Push credit',
    input: { channel: 'app_push' as const, sender: 'net.one97.paytm', body: 'Received ₹200.00 from Priya on Paytm. UPI Ref: 636517171717.' },
    bankCode: 'paytm', amountPaise: 20000, utr: '636517171717', trusted: true, confidence: 'high',
  },
  {
    name: 'PhonePe App Push credit',
    input: { channel: 'app_push' as const, sender: 'com.phonepe.app', body: 'You have received ₹1,250.00 from Amit on PhonePe. UTR 636518181818.' },
    bankCode: 'phonepe', amountPaise: 125000, utr: '636518181818', trusted: true, confidence: 'high',
  },
  {
    name: 'Google Pay App Push credit',
    input: { channel: 'app_push' as const, sender: 'com.google.android.apps.nbu.paisa.user', body: 'Google Pay: Received ₹350.00 from Sneha. UPI Transaction ID 636519191919.' },
    bankCode: 'gpay', amountPaise: 35000, utr: '636519191919', trusted: true, confidence: 'high',
  },
  {
    name: 'CRED Email credit',
    input: { channel: 'email' as const, sender: 'alerts@cred.club', subject: 'Payment Received', body: 'You received INR 999.00 via CRED UPI. Ref: 636520202020.' },
    bankCode: 'cred', amountPaise: 99900, utr: '636520202020', trusted: true, confidence: 'high',
  },
];

for (const tc of BANK_CASES) {
  if ('skip' in tc && tc.skip) continue;
  test(`multi-bank parser: ${tc.name}`, () => {
    const res = parseCreditAlert(tc.input);
    assert.equal(res.accepted, true);
    assert.equal(res.bankCode, tc.bankCode);
    assert.equal(res.amountPaise, tc.amountPaise);
    assert.equal(res.utr, tc.utr);
    assert.equal(res.trustedSender, tc.trusted);
    assert.equal(res.confidence, tc.confidence);
  });
}

test('spoofed sender pretending to be PNB is downgraded to review (never trusted)', () => {
  const res = parseCreditAlert({
    channel: 'email',
    sender: 'scammer@random-mail.xyz',
    subject: 'PNB Alert',
    body: 'Rs.499.00 credited to your PNB A/c X1234. Ref 636599990000.',
  });
  assert.equal(res.accepted, true);
  assert.equal(res.bankCode, 'pnb');
  assert.equal(res.trustedSender, false);
  assert.equal(res.confidence, 'review');
});

test('bankFilterMode restricts accepted banks cleanly', () => {
  const fam = parseCreditAlert(
    { channel: 'email', sender: 'no-reply@fampay.in', body: 'You received ₹499.00 on FamApp. Ref 636511122233.' },
    { bankFilterMode: 'pnb' },
  );
  assert.equal(fam.accepted, false);
  assert.match(String(fam.reason), /bank_filtered:famapp/);
});

test('negative cases: debits, OTPs, outgoing transfers, reversals, failed, promos are rejected', () => {
  const negatives = [
    { channel: 'sms' as const, sender: 'AD-PNBSMS', body: 'A/c X1234 debited with Rs.499.00 on 29-12-26 via UPI. Ref 636500000001.' },
    { channel: 'sms' as const, sender: 'AD-PNBSMS', body: 'Your OTP for Rs.499.00 credit alert login is 123456. Do not share.' },
    { channel: 'sms' as const, sender: 'AD-PNBSMS', body: 'You have paid Rs.499.00 to merchant@upi via UPI.' },
    { channel: 'email' as const, sender: 'alerts@pnb.co.in', body: 'Transaction of Rs.499.00 failed and could not be completed.' },
    { channel: 'email' as const, sender: 'alerts@pnb.co.in', body: 'Reversal of Rs.499.00 credited to your account as refund initiated.' },
    { channel: 'email' as const, sender: 'no-reply@fampay.in', body: 'Cashback offer! Win up to ₹500 when you pay Rs.100 today.' },
    { channel: 'sms' as const, sender: 'VM-ICICIB', body: 'EMI due reminder: Rs.12,000.00 payable on 05-Jan-27.' },
  ];
  for (const input of negatives) {
    const res = parseCreditAlert(input);
    assert.equal(res.accepted, false, `Should reject: ${input.body}`);
  }
});

test('real FamApp and PNB credit emails with OTP safety disclaimers are accepted and extract 12-digit UTR', () => {
  const fam = parseCreditAlert({
    channel: 'email',
    sender: 'no-reply@famapp.in',
    subject: 'You received ₹1.0 in your FamX account',
    body: 'Hey User, You have successfully received₹1.0from TEST SENDER Transaction ID : FMPIB7308340683 Date : 01:07 AM IST, 31 December 2026 Updated Balance : ₹295.53 UTR : 010727479341 Disclaimer: Please do not share your FamApp OTP, card details and any confidential information with anyone even if they claim to be from Fam.',
  });
  assert.equal(fam.accepted, true);
  assert.equal(fam.bankCode, 'famapp');
  assert.equal(fam.trustedSender, true);
  assert.equal(fam.amountPaise, 100);
  assert.equal(fam.utr, '010727479341');
  assert.equal(fam.confidence, 'high');

  const pnb = parseCreditAlert({
    channel: 'email',
    sender: 'alerts@pnb.co.in',
    subject: 'PNB Credit Alert',
    body: 'Your A/c XX1234 credited with INR 499.01 via UPI Ref 636011442299. Never share your OTP, PIN or password with anyone.',
  });
  assert.equal(pnb.accepted, true);
  assert.equal(pnb.bankCode, 'pnb');
  assert.equal(pnb.amountPaise, 49901);
  assert.equal(pnb.utr, '636011442299');

  const realOtp = parseCreditAlert({
    channel: 'email',
    sender: 'no-reply@famapp.in',
    subject: 'Your OTP',
    body: 'Your OTP for login is 482910. Valid for 5 minutes.',
  });
  assert.equal(realOtp.accepted, false);
  assert.equal(realOtp.reason, 'otp_message');
});

