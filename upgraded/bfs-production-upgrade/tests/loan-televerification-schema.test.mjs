import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeLoanTeleverificationForm,
  LOAN_FORM_SCHEMA_VERSION,
  LOAN_PRODUCTS,
  assertLoanTeleverificationComplete,
} from '../netlify/functions/shared/loan-televerification.mjs';

const base = {
  applicant:{name:'Test Applicant',dateOfBirth:'1992-04-15',gender:'male'},
  contact:{primaryMobile:'9876543210',email:'qa@example.test'},
  loan:{product:'Personal Loan',requestedAmount:250000,requestedTenureMonths:48},
  employment:{type:'salaried_private',organisation:'Example Ltd',netMonthlyIncome:45000},
  call:{outcome:'connected',language:'Hindi',customerConfirmed:true},
};

test('schema version and current BFS loan product list remain explicit',()=>{
 assert.equal(LOAN_FORM_SCHEMA_VERSION,1);
 assert.deepEqual(LOAN_PRODUCTS,['Home Loan','Personal Loan','Loan Against Property','New Car Loan','Used Car Loan']);
});

test('normalizes allowed form fields and preserves requested amount separately from later outcome',()=>{
 const result=normalizeLoanTeleverificationForm(base,{leadLoan:'Personal Loan'});
 assert.equal(result.applicant.name,'Test Applicant');
 assert.equal(result.loan.requestedAmount,250000);
 assert.equal(result.postSanction.approvedAmount,undefined);
});

test('rejects unknown root and nested fields including caller-controlled source identity',()=>{
 assert.throws(()=>normalizeLoanTeleverificationForm({...base,sourceType:'fake'}),/Unsupported form field/);
 assert.throws(()=>normalizeLoanTeleverificationForm({...base,applicant:{...base.applicant,panNumber:'ABCDE1234F'}}),/Unsupported applicant field/);
});

test('rejects invalid lead loan mismatch and invalid product',()=>{
 assert.throws(()=>normalizeLoanTeleverificationForm(base,{leadLoan:'Home Loan'}),/must match the lead loan product/);
 assert.throws(()=>normalizeLoanTeleverificationForm({...base,loan:{product:'Crypto Loan'}}),/Invalid loan product/);
});

test('validates Indian contact numbers, IFSC and PIN code',()=>{
 assert.throws(()=>normalizeLoanTeleverificationForm({...base,contact:{primaryMobile:'12345'}}),/valid 10-digit/);
 assert.throws(()=>normalizeLoanTeleverificationForm({...base,bank:{ifsc:'BAD'}}),/valid 11-character IFSC/);
 assert.throws(()=>normalizeLoanTeleverificationForm({...base,address:{pinCode:'123'}}),/six digits/);
});

test('only last-four identifiers are accepted for PAN, ID and bank details',()=>{
 assert.throws(()=>normalizeLoanTeleverificationForm({...base,kyc:{panLast4:'ABCDE1234F'}}),/last four/);
 assert.throws(()=>normalizeLoanTeleverificationForm({...base,bank:{accountLast4:'1234567890'}}),/too long|last four/);
 assert.equal(normalizeLoanTeleverificationForm({...base,kyc:{panLast4:'23F9'}}).kyc.panLast4,'23F9');
});

test('enforces conditional employment enums and bounded numerical values',()=>{
 assert.throws(()=>normalizeLoanTeleverificationForm({...base,employment:{type:'unemployed'}}),/Invalid employment type/);
 assert.throws(()=>normalizeLoanTeleverificationForm({...base,loan:{product:'Personal Loan',requestedAmount:-1}}),/outside the allowed range/);
});

test('protects sanction/disbursement fields behind a separate permission',()=>{
 const input={...base,postSanction:{approvedAmount:200000,disbursedAmount:180000,disbursementDate:'2026-12-20'}};
 assert.throws(()=>normalizeLoanTeleverificationForm(input),/require separate permission/);
 const result=normalizeLoanTeleverificationForm(input,{allowOutcome:true});
 assert.equal(result.postSanction.approvedAmount,200000);
 assert.equal(result.postSanction.disbursedAmount,180000);
});

test('does not allow disbursed value above the approved amount',()=>{
 assert.throws(()=>normalizeLoanTeleverificationForm({...base,postSanction:{approvedAmount:100000,disbursedAmount:120000}},{allowOutcome:true}),/cannot exceed/);
});

test('limits references to two, validates call status, and constrains callback dates',()=>{
 assert.throws(()=>normalizeLoanTeleverificationForm({...base,references:[{name:'A'},{name:'B'},{name:'C'}]}),/At most two references/);
 assert.throws(()=>normalizeLoanTeleverificationForm({...base,call:{outcome:'approved'}}),/Invalid call outcome/);
 assert.throws(()=>normalizeLoanTeleverificationForm({...base,call:{callbackAt:'not-a-date'}}),/valid date/);
});


test('completed tele-verification requires a connected call, customer confirmation and minimum loan-profile details', () => {
  const complete = {
    applicant: { name: 'QA Applicant', dateOfBirth: '1990-05-02', gender: 'male' },
    contact: { primaryMobile: '9876543210' },
    address: { line1: 'Test address', pinCode: '243001', city: 'Bareilly', state: 'Uttar Pradesh' },
    employment: { type: 'salaried_private', organisation: 'QA Company', designation: 'Officer', natureOfWork: 'Operations', netMonthlyIncome: 35000 },
    loan: { product: 'Personal Loan', requestedAmount: 200000, purpose: 'Home improvement' },
    call: { outcome: 'connected', customerConsent: true, customerConfirmed: true },
  };
  assert.equal(assertLoanTeleverificationComplete(complete), true);
  assert.throws(() => assertLoanTeleverificationComplete({ ...complete, call: { outcome: 'no_answer', customerConsent: false, customerConfirmed: false } }), /Save this attempt as a draft/);
  assert.throws(() => assertLoanTeleverificationComplete({ ...complete, address: { line1: 'Test' } }), /residential address/);
  assert.throws(() => assertLoanTeleverificationComplete({ ...complete, employment: { ...complete.employment, designation: '' } }), /designation and nature of work/);
});


test('separates requested, indicative offered, lender-approved and actually disbursed amounts', () => {
  const result = normalizeLoanTeleverificationForm({
    ...base,
    loan: { product: 'Personal Loan', requestedAmount: 300000, offeredAmount: 275000, offeredTenureMonths: 48 },
    postSanction: { approvedAmount: 250000, approvedTenureMonths: 48, disbursedAmount: 240000, disbursementDate: '2026-12-20', reportedBy: 'QA lender update' },
  }, { allowOutcome: true, leadLoan: 'Personal Loan' });
  assert.equal(result.loan.requestedAmount, 300000);
  assert.equal(result.loan.offeredAmount, 275000);
  assert.equal(result.postSanction.approvedAmount, 250000);
  assert.equal(result.postSanction.disbursedAmount, 240000);
  assert.notEqual(result.loan.requestedAmount, result.loan.offeredAmount);
  assert.notEqual(result.postSanction.approvedAmount, result.postSanction.disbursedAmount);
});

test('requires an approved amount and valid past date when disbursement is recorded', () => {
  assert.throws(
    () => normalizeLoanTeleverificationForm({ ...base, postSanction: { disbursedAmount: 100000 } }, { allowOutcome: true }),
    /approved amount before recording the disbursed amount/,
  );
  assert.throws(
    () => normalizeLoanTeleverificationForm({ ...base, postSanction: { approvedAmount: 120000, disbursedAmount: 100000, disbursementDate: '2999-01-01' } }, { allowOutcome: true }),
    /Disbursement date cannot be in the future/,
  );
});

test('rejects future or implausible date of birth and non-numeric bank account last four', () => {
  assert.throws(() => normalizeLoanTeleverificationForm({ ...base, applicant: { ...base.applicant, dateOfBirth: '2999-01-01' } }), /cannot be in the future/);
  assert.throws(() => normalizeLoanTeleverificationForm({ ...base, bank: { accountLast4: 'ABCD' } }), /exactly four digits/);
});


test('accepts valid Indian mobile, PIN, IFSC, date and four-digit account suffixes', () => {
  const result = normalizeLoanTeleverificationForm({
    ...base,
    address: { pinCode: '243001', city: 'Bareilly', state: 'Uttar Pradesh' },
    bank: { ifsc: 'SBIN0001234', accountLast4: '1234' },
    nominee: { name: 'QA Nominee', relationship: 'Spouse', gender: 'female', contactLast4: '4567' },
    references: [{ name: 'QA Reference', relationship: 'Friend', contactLast4: '6789' }],
  }, { leadLoan: 'Personal Loan' });
  assert.equal(result.contact.primaryMobile, '9876543210');
  assert.equal(result.address.pinCode, '243001');
  assert.equal(result.bank.ifsc, 'SBIN0001234');
  assert.equal(result.bank.accountLast4, '1234');
  assert.equal(result.nominee.contactLast4, '4567');
  assert.equal(result.references[0].contactLast4, '6789');
});


test('completed home and secured vehicle loans require product-specific information', () => {
  const complete = {
    applicant:{name:'QA Applicant',dateOfBirth:'1990-05-02',gender:'male'},
    contact:{primaryMobile:'9876543210'},
    address:{line1:'Test address',pinCode:'243001',city:'Bareilly',state:'Uttar Pradesh'},
    employment:{type:'salaried_private',organisation:'QA Company',designation:'Officer',natureOfWork:'Operations',netMonthlyIncome:35000},
    loan:{product:'Home Loan',requestedAmount:2500000,purpose:'Purchase'},
    call:{outcome:'connected',customerConsent:true,customerConfirmed:true},
  };
  assert.throws(()=>assertLoanTeleverificationComplete(complete),/home-loan property purpose/);
  assert.equal(assertLoanTeleverificationComplete({
    ...complete,
    loan:{...complete.loan,productDetails:{propertyPurpose:'Purchase',propertyType:'Flat',propertyAddress:'Bareilly'}},
  }),true);
  assert.throws(()=>assertLoanTeleverificationComplete({
    ...complete,
    loan:{product:'New Car Loan',requestedAmount:800000,purpose:'New car'},
  }),/make, model, variant, dealer and on-road price/);
  assert.equal(assertLoanTeleverificationComplete({
    ...complete,
    loan:{product:'Used Car Loan',requestedAmount:300000,purpose:'Used car',productDetails:{
      vehicleMake:'Maruti',vehicleModel:'Swift',vehicleYear:2020,sellerName:'QA Seller',usedVehicleValuation:350000,
    }},
  }),true);
});


test('completed form requires explicit customer consent to continue', () => {
  const complete = {
    applicant: { name:'QA Applicant',dateOfBirth:'1990-05-02',gender:'male' },
    contact: { primaryMobile:'9876543210' },
    address: { line1:'Test address',pinCode:'243001',city:'Bareilly',state:'Uttar Pradesh' },
    employment: { type:'salaried_private',organisation:'QA Company',designation:'Officer',natureOfWork:'Operations',netMonthlyIncome:35000 },
    loan: { product:'Personal Loan',requestedAmount:200000,purpose:'Home improvement' },
    call: { outcome:'connected',customerConfirmed:true,customerConsent:false },
  };
  assert.throws(()=>assertLoanTeleverificationComplete(complete),/customer consent to continue/);
  assert.equal(assertLoanTeleverificationComplete({...complete,call:{...complete.call,customerConsent:true}}),true);
});


test('normalizes existing BFS loan labels including LAP aliases', () => {
  const lap = normalizeLoanTeleverificationForm({
    ...base, loan:{product:'LAP',requestedAmount:500000},
  }, { leadLoan:'Loan Against Property' });
  assert.equal(lap.loan.product,'Loan Against Property');
  const caseVariant = normalizeLoanTeleverificationForm({
    ...base, loan:{product:'personal loan',requestedAmount:200000},
  }, { leadLoan:'Personal Loan' });
  assert.equal(caseVariant.loan.product,'Personal Loan');
  assert.throws(() => normalizeLoanTeleverificationForm({
    ...base, loan:{product:'Home Loan',requestedAmount:200000},
  }, { leadLoan:'Personal Loan' }),/must match the lead loan product/);
});

test('incomplete completed-form validation is not treated as a revision conflict', () => {
  assert.throws(
    () => assertLoanTeleverificationComplete({}),
    error => error?.status === 422 && error?.code === 'FORM_INCOMPLETE',
  );
});
