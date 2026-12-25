import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeLoanTeleverificationForm,
  LOAN_FORM_SCHEMA_VERSION,
  LOAN_PRODUCTS,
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
 const input={...base,postSanction:{approvedAmount:200000,disbursedAmount:180000}};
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
