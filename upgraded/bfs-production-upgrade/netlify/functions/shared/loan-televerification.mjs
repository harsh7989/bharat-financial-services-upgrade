const ALLOWED_KEYS = Object.freeze({
  root: ['applicant','contact','address','employment','loan','bank','kyc','references','nominee','manager','documentsProvided','call','postSanction'],
  applicant: ['name','fatherOrSpouseName','motherName','dateOfBirth','gender','dependents','maritalStatus','residenceType'],
  contact: ['primaryMobile','alternateMobile','email','landlineHome','landlineOffice','whatsapp'],
  address: ['line1','landmark','pinCode','city','district','state','yearsCurrentAddress','yearsCurrentCity','isPermanent'],
  employment: ['type','organisation','organisationType','officeAddress','officeLandmark','officePinCode','officeCity','officeDistrict','officeState','officialPhone','officialEmail','designation','natureOfWork','industryType','totalExperienceYears','currentTenureYears','netMonthlyIncome','lastYearItrAmount'],
  loan: ['product','schemeName','requestedAmount','requestedTenureMonths','purpose','estimatedEmi','repaymentMode','productDetails'],
  productDetails: ['propertyPurpose','propertyType','propertyAddress','propertyValue','ownContribution','sellerOrBuilder','existingPropertyLoan','vehicleMake','vehicleModel','vehicleVariant','vehicleYear','vehicleRegistrationLast4','dealerName','onRoadPrice','downPayment','usedVehicleValuation','sellerName'],
  bank: ['bankName','branchName','ifsc','accountHolderName','accountLast4'],
  kyc: ['panLast4','identityProofType','identityNumberLast4'],
  reference: ['name','contactLast4','relationship'],
  nominee: ['name','relationship','gender','contactLast4'],
  manager: ['name','code'],
  call: ['outcome','language','customerConfirmed','callbackAt','remarks'],
  postSanction: ['approvedAmount','approvedTenureMonths','processingFees','otherCharges','insuranceAmount','disbursedAmount','disbursementDate','lenderLoanAccountLast4','reportedBy'],
});
export const LOAN_FORM_SCHEMA_VERSION = 1;
export const LOAN_PRODUCTS = Object.freeze([
  'Home Loan','Personal Loan','Loan Against Property','New Car Loan','Used Car Loan',
]);
export const EMPLOYMENT_TYPES = Object.freeze([
  'salaried_private','salaried_government','self_employed',
]);
export const TELEPHONE_CALL_OUTCOMES = Object.freeze([
  'connected','no_answer','callback_requested','wrong_number','customer_unavailable','declined',
]);
export const DOCUMENT_TYPES = Object.freeze([
  'PAN','Aadhaar (masked)','Passport','Voter ID','Driving Licence','Address Proof',
  'Salary Slip','Bank Statement','ITR','Property Documents','Business Documents','Other',
]);

function object(value, name) {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw Object.assign(new Error(name + ' must be an object.'), { status: 400 });
  }
  return value;
}
function assertKeys(value, allowed, name) {
  const unknown = Object.keys(value).filter(key => !allowed.includes(key));
  if (unknown.length) {
    throw Object.assign(new Error('Unsupported ' + name + ' field: ' + unknown[0]), { status: 400 });
  }
}
function text(value, max, name) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw Object.assign(new Error(name + ' must be text.'), { status: 400 });
  }
  const result = String(value).replace(/[\u0000-\u001F\u007F]/g, ' ').trim();
  if (result.length > max) throw Object.assign(new Error(name + ' is too long.'), { status: 400 });
  return result;
}
function number(value, max, name, integer = false) {
  if (value === undefined || value === null || value === '') return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > max || (integer && !Number.isInteger(parsed))) {
    throw Object.assign(new Error(name + ' is outside the allowed range.'), { status: 400 });
  }
  return parsed;
}
function choice(value, allowed, name) {
  const result = text(value, 80, name);
  if (result && !allowed.includes(result)) {
    throw Object.assign(new Error('Invalid ' + name + '.'), { status: 400 });
  }
  return result;
}
function mobile(value, name) {
  const result = text(value, 10, name);
  if (result && !/^[6-9]\d{9}$/.test(result)) {
    throw Object.assign(new Error(name + ' must be a valid 10-digit Indian mobile number.'), { status: 400 });
  }
  return result;
}
function date(value, name) {
  const result = text(value, 10, name);
  if (result && (!/^\d{4}-\d{2}-\d{2}$/.test(result) || Number.isNaN(Date.parse(result)))) {
    throw Object.assign(new Error(name + ' must be a valid date.'), { status: 400 });
  }
  return result;
}
function lastFour(value, name) {
  const result = text(value, 4, name).toUpperCase();
  if (result && !/^[A-Z0-9]{4}$/.test(result)) {
    throw Object.assign(new Error(name + ' must contain only the last four letters or digits.'), { status: 400 });
  }
  return result;
}
function email(value, name) {
  const result = text(value, 160, name).toLowerCase();
  if (result && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result)) {
    throw Object.assign(new Error(name + ' is not a valid email address.'), { status: 400 });
  }
  return result;
}

export function normalizeLoanTeleverificationForm(input, {
  leadLoan = '',
  allowOutcome = false,
} = {}) {
  const root = object(input, 'Form');
  assertKeys(root, ALLOWED_KEYS.root, 'form');

  const applicant = object(root.applicant, 'Applicant');
  assertKeys(applicant, ALLOWED_KEYS.applicant, 'applicant');
  const contact = object(root.contact, 'Contact');
  assertKeys(contact, ALLOWED_KEYS.contact, 'contact');
  const address = object(root.address, 'Address');
  assertKeys(address, ALLOWED_KEYS.address, 'address');
  const employment = object(root.employment, 'Employment');
  assertKeys(employment, ALLOWED_KEYS.employment, 'employment');
  const loan = object(root.loan, 'Loan');
  assertKeys(loan, ALLOWED_KEYS.loan, 'loan');
  const productDetails = object(loan.productDetails, 'Loan product details');
  assertKeys(productDetails, ALLOWED_KEYS.productDetails, 'loan product details');
  const bank = object(root.bank, 'Bank details');
  assertKeys(bank, ALLOWED_KEYS.bank, 'bank details');
  const kyc = object(root.kyc, 'KYC details');
  assertKeys(kyc, ALLOWED_KEYS.kyc, 'KYC details');
  const manager = object(root.manager, 'Manager');
  assertKeys(manager, ALLOWED_KEYS.manager, 'manager');
  const call = object(root.call, 'Call outcome');
  assertKeys(call, ALLOWED_KEYS.call, 'call outcome');
  const postSanction = object(root.postSanction, 'Post-sanction details');
  assertKeys(postSanction, ALLOWED_KEYS.postSanction, 'post-sanction details');
  if (!allowOutcome && Object.values(postSanction).some(value => value !== '' && value !== null && value !== undefined)) {
    throw Object.assign(new Error('Post-sanction and disbursement fields require separate permission.'), { status: 403 });
  }

  const product = choice(loan.product || leadLoan, LOAN_PRODUCTS, 'loan product');
  if (leadLoan && product && product !== leadLoan) {
    throw Object.assign(new Error('The form loan product must match the lead loan product.'), { status: 409 });
  }
  const employmentType = choice(employment.type, EMPLOYMENT_TYPES, 'employment type');
  const callOutcome = choice(call.outcome, TELEPHONE_CALL_OUTCOMES, 'call outcome');
  if (root.documentsProvided !== undefined && (!Array.isArray(root.documentsProvided) || root.documentsProvided.length > DOCUMENT_TYPES.length)) {\n    throw Object.assign(new Error('Invalid document checklist.'), { status: 400 });\n  }\n  const documentsProvided = Array.isArray(root.documentsProvided) ? [...new Set(root.documentsProvided.map(value =>\n    choice(value, DOCUMENT_TYPES, 'document type')\n  ))].filter(Boolean) : [];
  if (documentsProvided.length > DOCUMENT_TYPES.length) {
    throw Object.assign(new Error('Too many document types were selected.'), { status: 400 });
  }
  if (Array.isArray(root.references) && root.references.length > 2) {\n    throw Object.assign(new Error('At most two references may be recorded.'), { status: 400 });\n  }\n  const references = Array.isArray(root.references) ? root.references.map((item, index) => {
    const ref = object(item, 'Reference ' + (index + 1));
    assertKeys(ref, ALLOWED_KEYS.reference, 'reference');
    return {
      name: text(ref.name, 100, 'Reference name'),
      contactLast4: lastFour(ref.contactLast4, 'Reference contact last four'),
      relationship: text(ref.relationship, 60, 'Reference relationship'),
    };
  }) : [];
  if (root.references !== undefined && !Array.isArray(root.references)) {
    throw Object.assign(new Error('References must be a list.'), { status: 400 });
  }
  if (references.length > 2) throw Object.assign(new Error('At most two references may be recorded.'), { status: 400 });
  const nominee = object(root.nominee, 'Nominee');
  assertKeys(nominee, ALLOWED_KEYS.nominee, 'nominee');
  const genderValues = ['male','female','third_gender','prefer_not_to_say'];
  const maritalValues = ['married','single','divorced','widowed','other'];
  const residenceValues = ['self_owned','rented','family_owned','hostel','company_provided','paying_guest','other'];
  const repaymentValues = ['NACH','ECS','UPI','Standing Instruction','Other'];
  const organisationValues = ['government','private','limited','public','proprietorship','partnership','society','other'];
  const ifsc = text(bank.ifsc, 11, 'IFSC').toUpperCase();
  if (ifsc && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc)) {
    throw Object.assign(new Error('Enter a valid 11-character IFSC code.'), { status: 400 });
  }
  const pinCode = text(address.pinCode, 6, 'PIN code');
  if (pinCode && !/^\d{6}$/.test(pinCode)) {
    throw Object.assign(new Error('PIN code must contain six digits.'), { status: 400 });
  }
  const employmentPinCode = text(employment.officePinCode, 6, 'Office PIN code');
  if (employmentPinCode && !/^\d{6}$/.test(employmentPinCode)) {
    throw Object.assign(new Error('Office PIN code must contain six digits.'), { status: 400 });
  }
  const callbackAt = date(call.callbackAt, 'Callback date');
  const dateOfBirth = date(applicant.dateOfBirth, 'Date of birth');
  const approvedAmount = number(postSanction.approvedAmount, 100000000, 'Approved amount');
  const disbursedAmount = number(postSanction.disbursedAmount, 100000000, 'Disbursed amount');
  if (disbursedAmount !== null && approvedAmount !== null && disbursedAmount > approvedAmount) {
    throw Object.assign(new Error('Disbursed amount cannot exceed the approved amount.'), { status: 400 });
  }

  return {
    applicant: {
      name: text(applicant.name, 100, 'Applicant name'),
      fatherOrSpouseName: text(applicant.fatherOrSpouseName, 100, 'Father/spouse name'),
      motherName: text(applicant.motherName, 100, 'Mother name'),
      dateOfBirth,
      gender: choice(applicant.gender, genderValues, 'gender'),
      dependents: number(applicant.dependents, 30, 'Dependants', true),
      maritalStatus: choice(applicant.maritalStatus, maritalValues, 'marital status'),
      residenceType: choice(applicant.residenceType, residenceValues, 'residence type'),
    },
    contact: {
      primaryMobile: mobile(contact.primaryMobile, 'Primary mobile'),
      alternateMobile: mobile(contact.alternateMobile, 'Alternate mobile'),
      email: email(contact.email, 'Email'),
      landlineHome: text(contact.landlineHome, 20, 'Home landline'),
      landlineOffice: text(contact.landlineOffice, 20, 'Office landline'),
      whatsapp: mobile(contact.whatsapp, 'WhatsApp number'),
    },
    address: {
      line1: text(address.line1, 300, 'Address'),
      landmark: text(address.landmark, 120, 'Landmark'),
      pinCode,
      city: text(address.city, 80, 'City'),
      district: text(address.district, 80, 'District'),
      state: text(address.state, 80, 'State'),
      yearsCurrentAddress: number(address.yearsCurrentAddress, 80, 'Years at current address'),
      yearsCurrentCity: number(address.yearsCurrentCity, 80, 'Years in current city'),
      isPermanent: address.isPermanent === true,
    },
    employment: {
      type: employmentType,
      organisation: text(employment.organisation, 160, 'Organisation/business'),
      organisationType: choice(employment.organisationType, organisationValues, 'organisation type'),
      officeAddress: text(employment.officeAddress, 300, 'Office/business address'),
      officeLandmark: text(employment.officeLandmark, 120, 'Office landmark'),
      officePinCode: employmentPinCode,
      officeCity: text(employment.officeCity, 80, 'Office city'),
      officeDistrict: text(employment.officeDistrict, 80, 'Office district'),
      officeState: text(employment.officeState, 80, 'Office state'),
      officialPhone: mobile(employment.officialPhone, 'Official phone'),
      officialEmail: email(employment.officialEmail, 'Official email'),
      designation: text(employment.designation, 100, 'Designation'),
      natureOfWork: text(employment.natureOfWork, 160, 'Nature of work/business'),
      industryType: text(employment.industryType, 120, 'Industry type'),
      totalExperienceYears: number(employment.totalExperienceYears, 80, 'Total work/business experience'),
      currentTenureYears: number(employment.currentTenureYears, 80, 'Current job/business tenure'),
      netMonthlyIncome: number(employment.netMonthlyIncome, 100000000, 'Net monthly income'),
      lastYearItrAmount: number(employment.lastYearItrAmount, 100000000, 'Last year ITR amount'),
    },
    loan: {
      product,
      schemeName: text(loan.schemeName, 120, 'Scheme name'),
      requestedAmount: number(loan.requestedAmount, 100000000, 'Requested amount'),
      requestedTenureMonths: number(loan.requestedTenureMonths, 600, 'Requested tenure', true),
      purpose: text(loan.purpose, 250, 'Loan purpose'),
      estimatedEmi: number(loan.estimatedEmi, 100000000, 'Estimated EMI'),
      repaymentMode: choice(loan.repaymentMode, repaymentValues, 'repayment mode'),
      productDetails: Object.fromEntries(Object.entries(productDetails).map(([key, value]) => [
        key, typeof value === 'boolean' ? value : text(value, 250, 'Loan product detail'),
      ])),
    },
    bank: {
      bankName: text(bank.bankName, 120, 'Bank name'),
      branchName: text(bank.branchName, 120, 'Bank branch'),
      ifsc,
      accountHolderName: text(bank.accountHolderName, 120, 'Account holder name'),
      accountLast4: lastFour(bank.accountLast4, 'Bank account last four'),
    },
    kyc: {
      panLast4: lastFour(kyc.panLast4, 'PAN last four'),
      identityProofType: text(kyc.identityProofType, 80, 'Identity proof type'),
      identityNumberLast4: lastFour(kyc.identityNumberLast4, 'Identity proof last four'),
    },
    references,
    nominee: {
      name: text(nominee.name, 100, 'Nominee name'),
      relationship: text(nominee.relationship, 60, 'Nominee relationship'),
      gender: choice(nominee.gender, genderValues, 'nominee gender'),
      contactLast4: lastFour(nominee.contactLast4, 'Nominee contact last four'),
    },
    manager: {
      name: text(manager.name, 100, 'Manager name'),
      code: text(manager.code, 40, 'Manager code'),
    },
    documentsProvided,
    call: {
      outcome: callOutcome,
      language: text(call.language, 60, 'Call language'),
      customerConfirmed: typeof call.customerConfirmed === 'boolean' ? call.customerConfirmed : null,
      callbackAt,
      remarks: text(call.remarks, 1500, 'Call remarks'),
    },
    postSanction: allowOutcome ? {
      approvedAmount,
      approvedTenureMonths: number(postSanction.approvedTenureMonths, 600, 'Approved tenure', true),
      processingFees: number(postSanction.processingFees, 10000000, 'Processing fees'),
      otherCharges: number(postSanction.otherCharges, 10000000, 'Other charges'),
      insuranceAmount: number(postSanction.insuranceAmount, 10000000, 'Insurance amount'),
      disbursedAmount,
      disbursementDate: date(postSanction.disbursementDate, 'Disbursement date'),
      lenderLoanAccountLast4: lastFour(postSanction.lenderLoanAccountLast4, 'Loan account last four'),
      reportedBy: text(postSanction.reportedBy, 120, 'Outcome reported by'),
    } : {},
  };
}
